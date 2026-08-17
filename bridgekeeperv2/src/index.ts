/**
 * BridgeKeeper — top-level orchestrator for the Verus-Ethereum bridge.
 *
 * Exports start/stop/status for both programmatic use and CLI invocation.
 * Wires together ConfigManager, RpcServer, BridgeService, and all dependencies
 * using constructor injection (no global mutable state).
 *
 * Usage:
 *   import { BridgeKeeper } from './index';
 *   const bridge = new BridgeKeeper();
 *   await bridge.start({ ticker: 'VRSC' });
 */

import { IBridgeConfig, IServerStatus, ServerStatus } from './types/common';
import { ConfigManager } from './config/ConfigManager';
import { validateConfFile, formatConfigProblems } from './config/validate';
import { RpcServer } from './server/RpcServer';
import { RpcRouter } from './server/RpcRouter';
import { EthereumProvider } from './ethereum/EthereumProvider';
import { ContractManager } from './ethereum/ContractManager';
import { TransactionSender } from './ethereum/TransactionSender';
import { EventListener } from './ethereum/EventListener';
import { BridgeService } from './bridge/BridgeService';
import { CacheManager } from './cache/CacheManager';
import { GLOBAL_TIME_DELTA } from './config/constants';
import { createLogger } from './utils/logger';

const log = createLogger(undefined, { component: 'keeper' });

export class BridgeKeeper {
    private rpcServer: RpcServer | null = null;
    private bridgeService: BridgeService | null = null;
    private configManager: ConfigManager | null = null;
    private cache: CacheManager | null = null;

    /**
     * Invoked once an RPC-initiated shutdown has completed, with the exit
     * code the process should use. Injected rather than calling process.exit
     * here, so importing this class does not give it the power to end
     * someone else's process. The CLI supplies process.exit.
     */
    onShutdownComplete: (code: number) => void = () => {};

    /** Run the shutdown requested over RPC and report the outcome. */
    private async shutdownFromRpc(): Promise<void> {
        const result = await this.stop();
        if (result instanceof Error) {
            log.error('shutdown requested over rpc failed', { message: result.message });
            this.onShutdownComplete(1);
            return;
        }
        this.onShutdownComplete(0);
    }

    /**
     * Start the bridge keeper.
     *
     * 1. Loads configuration from veth.conf
     * 2. Initializes Ethereum provider + contracts
     * 3. Builds the handler chain and wires dependencies
     * 4. Starts the HTTP RPC server
     *
     * @param config - Bridge configuration (ticker, debug flags, etc.)
     * @returns true on success, Error on failure
     */
    async start(config: IBridgeConfig): Promise<boolean | Error> {
        try {
            // --- Config ---
            const configManager = new ConfigManager(config.ticker ?? 'VRSC');
            const confData = await configManager.load();
            this.configManager = configManager;

            // Fail fast, naming the conf key. Everything below this point
            // reports a misconfiguration as a library-internal message that
            // never mentions the conf file.
            if (configManager.isFreshInstall) {
                throw new Error(
                    `A default configuration was created at ${configManager.confPath}. ` +
                        'Fill in ethnode, delegatorcontractaddress and privatekey, then restart.',
                );
            }

            const problems = validateConfFile(confData);
            if (problems.length > 0) {
                throw new Error(formatConfigProblems(problems, configManager.confPath));
            }

            // --- Ethereum layer ---
            const provider = new EthereumProvider({
                url: confData.ethnode,
                autoReconnect: true,
                reconnectIntervalMs: 5_000,
                maxReconnectAttempts: 10,
            });

            const contracts = new ContractManager(provider, confData.delegatorcontractaddress);
            const txSender = new TransactionSender(provider);
            const eventListener = new EventListener(provider, contracts);

            // --- Cache ---
            const cache = new CacheManager({
                apiTtlMs: GLOBAL_TIME_DELTA,
                blockTtlMs: GLOBAL_TIME_DELTA * 5,
                importTtlMs: GLOBAL_TIME_DELTA * 5,
            });
            // prune() existed but had no caller, and the live keys are unique
            // per call, so nothing was ever re-read and nothing ever expired.
            cache.startPruning();
            this.cache = cache;

            // --- Bridge service (wires handlers + Ethereum layer) ---
            const bridgeService = new BridgeService({
                config: configManager,
                provider,
                contracts,
                cache,
                txSender,
                eventListener,
                noImports: config.noImports ?? false,
            });

            // Initialize: connect provider, load contracts
            await bridgeService.initialize(confData.privatekey);
            this.bridgeService = bridgeService;

            // --- RPC Server ---
            const router = new RpcRouter();
            bridgeService.registerHandlers(router);

            // Add a stop handler that can be called via RPC
            router.register({
                method: 'stop',
                handle: async () => {
                    // Shut down after the response has been written. The
                    // previous 100 ms setTimeout was a race: nothing
                    // guaranteed the response had flushed, and nothing
                    // observed whether the shutdown succeeded.
                    //
                    // The process then exits. Previously stop() tore
                    // everything down and returned, leaving a process with no
                    // listener and no Ethereum connection that
                    // process.stdin.resume() kept alive forever — a zombie a
                    // supervisor reports as healthy.
                    setTimeout(() => void this.shutdownFromRpc(), 0);
                    return { result: 'Bridgekeeper stopping...' };
                },
            });

            const rpcServer = new RpcServer(router, {
                port: configManager.rpcPort,
                userpass: configManager.rpcUserPass,
                allowIp: configManager.rpcAllowIp,
                requestTimeoutMs: 20_000,
                debug: config.debug ?? false,
            });

            await rpcServer.listen();
            this.rpcServer = rpcServer;

            log.info('bridgekeeper started', { port: configManager.rpcPort, ticker: config.ticker ?? 'VRSC' });
            return true;
        } catch (error) {
            log.error('failed to start', { message: error instanceof Error ? error.message : String(error) });
            return error instanceof Error ? error : new Error(String(error));
        }
    }

    /**
     * Stop the bridge keeper.
     * Shuts down the RPC server, disconnects from Ethereum, and cleans up resources.
     */
    async stop(): Promise<boolean | Error> {
        try {
            // Stop accepting before tearing down what serves requests.
            if (this.rpcServer) {
                await this.rpcServer.close();
                this.rpcServer = null;
            }

            if (this.bridgeService) {
                await this.bridgeService.shutdown();
                this.bridgeService = null;
            }

            if (this.cache) {
                this.cache.stopPruning();
                this.cache = null;
            }

            log.info('bridgekeeper stopped');
            return true;
        } catch (error) {
            log.error('error while stopping', { message: error instanceof Error ? error.message : String(error) });
            return error instanceof Error ? error : new Error(String(error));
        }
    }

    /**
     * Get the current status of the bridge keeper.
     * Checks server listening state and WebSocket connection health.
     */
    async status(): Promise<IServerStatus> {
        const serverRunning = this.rpcServer?.isListening ?? false;
        let websocketOk = false;

        try {
            if (this.bridgeService) {
                websocketOk = await this.bridgeService.isHealthy();
            }
        } catch {
            websocketOk = false;
        }

        let status: ServerStatus;
        if (!serverRunning) {
            status = ServerStatus.OFF;
        } else if (websocketOk) {
            status = ServerStatus.OK;
        } else {
            status = ServerStatus.WEBSOCKET_FAULT;
        }

        return {
            serverRunning: status,
            logs: this.rpcServer?.recentLogs ?? [],
        };
    }
}

// Default export for library usage
export default BridgeKeeper;

// Re-export key types for consumers
export { IBridgeConfig, IServerStatus, ServerStatus } from './types/common';
export { ConfigManager } from './config/ConfigManager';

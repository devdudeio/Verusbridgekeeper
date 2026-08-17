/**
 * BridgeService — the main bridge orchestrator.
 * Wires all handlers, manages initialization, and coordinates bridge operations.
 */

import { EthereumProvider } from '../ethereum/EthereumProvider';
import { ContractManager } from '../ethereum/ContractManager';
import { TransactionSender } from '../ethereum/TransactionSender';
import { EventListener } from '../ethereum/EventListener';
import { CacheManager } from '../cache/CacheManager';
import { ConfigManager } from '../config/ConfigManager';
import { RpcRouter } from '../server/RpcRouter';
import { createHandlers, IHandlerDependencies } from './handlers';
import { createLogger } from '../utils/logger';

const log = createLogger(undefined, { component: 'bridge' });

export interface IBridgeServiceOptions {
    config: ConfigManager;
    provider: EthereumProvider;
    contracts: ContractManager;
    cache: CacheManager;
    txSender: TransactionSender;
    eventListener: EventListener;
    /** `--no-imports` from the command line. */
    noImports?: boolean;
}

export class BridgeService {
    private config: ConfigManager;
    private provider: EthereumProvider;
    private contracts: ContractManager;
    private txSender: TransactionSender;
    private eventListener: EventListener;
    private cache: CacheManager;
    private noImports: boolean;

    constructor(options: IBridgeServiceOptions) {
        this.config = options.config;
        this.provider = options.provider;
        this.contracts = options.contracts;
        this.txSender = options.txSender;
        this.eventListener = options.eventListener;
        this.cache = options.cache;
        this.noImports = options.noImports ?? false;
    }

    /** Initialize the bridge service: connect to Ethereum, load contracts, register handlers */
    async initialize(privateKey: string): Promise<void> {
        // Connect to Ethereum
        await this.provider.connect(privateKey);

        // Initialize contracts
        await this.contracts.initialize();

        // Set up event listeners
        this.eventListener.onBlock((blockNumber) => {
            // Update block cache
            log.debug('new block', { blockNumber });
        });

        this.eventListener.onNotarization((event) => {
            // Invalidate cached answers, but not the duplicate-submission
            // guards: a new notarization is exactly when resubmitting the
            // same one would do damage.
            this.cache.clearResponseCaches();
            // The event carries no Verus height (see EventListener), so report
            // what it does carry rather than printing a constant 0.
            log.info('new notarization observed', {
                ethHeight: event.ethHeight,
                txid: event.txid,
            });
        });

        await this.eventListener.start();
    }

    /** Register all RPC handlers with the router */
    registerHandlers(router: RpcRouter): void {
        const policy = {
            importsDisabled: this.noImports,
            submissionsDisabled: this.config.noWitnessSubmissions,
        };

        if (policy.submissionsDisabled) {
            log.warn('nowitnesssubmissions is set: this keeper will not submit transactions');
        } else if (policy.importsDisabled) {
            log.warn('--no-imports is set: this keeper will not submit imports');
        }

        const deps: IHandlerDependencies = {
            provider: this.provider,
            contracts: this.contracts,
            txSender: this.txSender,
            cache: this.cache,
            config: this.config,
            policy,
        };

        const handlers = createHandlers(deps);
        router.register(...handlers);
    }

    /** Shut down the bridge service */
    async shutdown(): Promise<void> {
        await this.eventListener.stop();
        await this.provider.disconnect();
    }

    /** Check if the WebSocket connection is healthy */
    async isHealthy(): Promise<boolean> {
        return this.provider.isOnline();
    }
}

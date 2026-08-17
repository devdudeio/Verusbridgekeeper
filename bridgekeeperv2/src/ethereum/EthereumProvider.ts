/**
 * EthereumProvider — manages ethers.js WebSocket provider with auto-reconnection.
 * Uses native WebSocket ping/pong heartbeat to detect half-open connections.
 * Replaces the web3.js provider setup from ethInteractor.js.
 */

import { ethers } from 'ethers';
import { IProviderOptions } from './types';
import { createLogger } from '../utils/logger';
import { padHex } from '../utils/hex';

const log = createLogger(undefined, { component: 'ethereum' });

/**
 * Floor for the reconnect interval. A configured 0 would turn the retry loop
 * into a busy loop against a dead endpoint.
 */
const MIN_RECONNECT_INTERVAL_MS = 100;

/** Upper bound on a liveness probe, so asking "are we healthy" cannot hang. */
const HEALTH_CHECK_TIMEOUT_MS = 5_000;

/**
 * The underlying ws.WebSocket supports ping/pong, but ethers' WebSocketLike
 * interface doesn't expose it. We use this to type-narrow the raw WebSocket
 * for heartbeat without importing ws as a direct dependency.
 */
interface RawWebSocket extends ethers.WebSocketLike {
    ping(data?: unknown, mask?: boolean, cb?: (err: Error) => void): void;
    on(event: string, listener: (...args: unknown[]) => void): this;
    removeAllListeners(event?: string): this;
}

export class EthereumProvider {
    private provider: ethers.WebSocketProvider | null = null;
    private wallet: ethers.Wallet | null = null;
    private options: Required<IProviderOptions>;
    private reconnectAttempts = 0;
    private reconnecting = false;
    private heartbeatInterval: ReturnType<typeof setInterval> | null = null;
    private pongReceived = true;
    private reconnectCallbacks: Array<() => void | Promise<void>> = [];
    private lastPrivateKey?: string;
    /** Set by disconnect() so an in-flight retry loop cannot resurrect the provider. */
    private stopped = false;

    /**
     * Whether disconnect() has been called.
     *
     * Read through a getter, not the field. attemptReconnect() returns early
     * on `this.stopped`, which narrows the field to false for the rest of the
     * function — including the retry loop below, where it is the exit
     * condition and is set from another task while the loop awaits. TypeScript
     * does not widen a property narrowing across an await; a getter call is
     * not narrowed at all.
     */
    private get isStopped(): boolean {
        return this.stopped;
    }
    private readonly createProvider: () => ethers.WebSocketProvider;

    /**
     * @param options - connection and reconnect settings
     * @param createProvider - provider factory, overridable so the reconnect
     *   path can be tested without a real endpoint
     */
    constructor(options: IProviderOptions, createProvider?: () => ethers.WebSocketProvider) {
        this.options = {
            autoReconnect: true,
            reconnectIntervalMs: 5_000,
            maxReconnectAttempts: 10,
            heartbeatIntervalMs: 30_000,
            txConfirmTimeoutMs: 120_000,
            connectTimeoutMs: 15_000,
            maxReconnectIntervalMs: 60_000,
            ...options,
        };
        this.createProvider =
            createProvider ??
            ((): ethers.WebSocketProvider =>
                new ethers.WebSocketProvider(this.options.url, undefined, {
                    staticNetwork: true,
                }));
    }

    /**
     * Register a callback invoked after a successful reconnection.
     * Use this to re-subscribe EventListener or refresh state.
     */
    onReconnect(callback: () => void | Promise<void>): void {
        this.reconnectCallbacks.push(callback);
    }

    /**
     * Initialize the WebSocket provider and wallet.
     *
     * This is the entry point for the *first* connection. It resets the
     * reconnect budget, which is why the retry loop must not call it — see
     * openConnection().
     */
    async connect(privateKey?: string): Promise<void> {
        this.stopped = false;
        this.reconnectAttempts = 0;
        await this.openConnection(privateKey);
    }

    /**
     * Open a socket and make it live. Deliberately does NOT touch
     * reconnectAttempts: attemptReconnect() calls this in a loop bounded by
     * that counter, and resetting it here made the bound unreachable.
     */
    private async openConnection(privateKey?: string): Promise<void> {
        this.stopHeartbeat();

        if (privateKey) {
            this.lastPrivateKey = privateKey;
        }

        // Release the socket, listeners and timers of any previous provider.
        // Reconnecting used to overwrite this.provider and leak the old one.
        await this.destroyProvider();

        const provider = this.createProvider();
        this.provider = provider;

        if (this.lastPrivateKey) {
            try {
                this.wallet = new ethers.Wallet(this.lastPrivateKey, provider);
            } catch {
                // ethers embeds the offending value in its INVALID_ARGUMENT
                // message, so letting this propagate prints the private key —
                // or something close enough to it to matter — into the log.
                // Never include the original error (invariant I4).
                throw new Error('Invalid private key in configuration: expected 32 bytes of hex');
            }
        }

        // Set up auto-reconnect on WebSocket close / error
        if (this.options.autoReconnect) {
            this.setupReconnection();
        }

        try {
            await this.waitUntilReady(provider);
        } catch (err) {
            // A provider that never answered must not be left installed, or
            // isOnline() and every handler will keep using a dead socket.
            await this.destroyProvider();
            throw err;
        }

        // Start ping/pong heartbeat after connection is established
        this.startHeartbeat();
    }

    /**
     * Wait until the socket can actually answer a call.
     *
     * `provider.ready` is a boolean getter in ethers v6, so the previous
     * `await this.provider.ready` resolved immediately and connect() could
     * not fail — a dead endpoint reported a successful connection, and the
     * retry loop logged "Successfully reconnected" against nothing.
     */
    private async waitUntilReady(provider: ethers.WebSocketProvider): Promise<void> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            await Promise.race([
                provider.getBlockNumber(),
                new Promise<never>((_resolve, reject) => {
                    timer = setTimeout(
                        () => reject(new Error('Timed out waiting for the Ethereum provider')),
                        this.options.connectTimeoutMs,
                    );
                }),
            ]);
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    /** Destroy and forget the current provider, if any. */
    private async destroyProvider(): Promise<void> {
        if (!this.provider) return;
        const provider = this.provider;
        this.provider = null;
        this.wallet = null;
        try {
            await provider.destroy();
        } catch {
            // Already torn down or in a bad state; nothing further to release.
        }
    }

    /** Get the underlying ethers provider */
    getProvider(): ethers.WebSocketProvider {
        if (!this.provider) {
            throw new Error('Provider not connected. Call connect() first.');
        }
        return this.provider;
    }

    /** Get the wallet (signer) instance */
    getWallet(): ethers.Wallet {
        if (!this.wallet) {
            throw new Error('Wallet not initialized. Provide a private key on connect().');
        }
        return this.wallet;
    }

    /** Transaction confirmation timeout in ms (for tx.wait) */
    get txConfirmTimeoutMs(): number {
        return this.options.txConfirmTimeoutMs;
    }

    /**
     * Check if the WebSocket connection is alive.
     *
     * Bounded: getBlockNumber() on a half-open socket never settles, and this
     * is called from the health path and from every getexports, so an
     * unbounded wait here hangs the thing asking whether we are healthy.
     */
    async isOnline(timeoutMs = HEALTH_CHECK_TIMEOUT_MS): Promise<boolean> {
        if (!this.provider) return false;

        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            await Promise.race([
                this.provider.getBlockNumber(),
                new Promise<never>((_resolve, reject) => {
                    timer = setTimeout(
                        () => reject(new Error('health check timed out')),
                        timeoutMs,
                    );
                }),
            ]);
            return true;
        } catch {
            return false;
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    /** Get the latest block */
    async getBlock(tag: string | number = 'latest'): Promise<ethers.Block | null> {
        return this.getProvider().getBlock(tag);
    }

    /**
     * Fetch a Merkle-Patricia storage proof for one slot of a contract.
     *
     * The storage key derivation lives here rather than in a handler: it is
     * knowledge about how Ethereum lays out a `mapping(uint256 => ...)`, not
     * about cross-chain exports. Handlers previously reached through
     * getProvider() to issue eth_getProof themselves, which is a large part
     * of why the export path could not be driven without an ethers-shaped
     * double.
     */
    async getStorageProof(
        address: string,
        mappingKey: number,
        slot: number,
        blockHeight: number,
    ): Promise<Record<string, unknown>> {
        // keccak256(abi.encode(key, slot)) - the standard layout for a
        // mapping declared at `slot`.
        const keyHex = padHex(mappingKey.toString(16), 32);
        const slotHex = padHex(slot.toString(16), 32);
        const storageKey = ethers.keccak256('0x' + keyHex + slotHex);

        return (await this.getProvider().send('eth_getProof', [
            address,
            [storageKey],
            '0x' + blockHeight.toString(16),
        ])) as Record<string, unknown>;
    }

    /**
     * Fetch a block together with one of its transactions, chosen by index.
     * Backs the gas price that goes into a proof root.
     */
    async getBlockWithTransaction(
        height: number,
        pick: (count: number) => number,
    ): Promise<{ block: ethers.Block; transaction: ethers.TransactionResponse }> {
        const provider = this.getProvider();
        const block = await provider.getBlock(height);
        if (!block || block.transactions.length === 0) {
            throw new Error(`No transactions for block: ${height}`);
        }

        // `pick` is supplied by the caller, so an out-of-range index is its
        // mistake to hear about rather than an undefined handed to
        // getTransaction — which resolves null and reports the wrong thing.
        const index = pick(block.transactions.length);
        const hash = block.transactions[index];
        if (hash === undefined) {
            throw new Error(
                `Transaction index ${index} out of range for block ${height} ` +
                    `(${block.transactions.length} transactions)`,
            );
        }

        const transaction = await provider.getTransaction(hash);
        if (!transaction) {
            throw new Error(`No transaction found in block: ${height}`);
        }
        return { block, transaction };
    }

    /**
     * Whether a transaction to `address` is already sitting in the mempool.
     *
     * The legacy checks this before both submitimports and
     * submitacceptednotarization (ethInteractor.js:1542, :1641) and skips the
     * submission if one is found. It matters more here than it looks: giving
     * every send its own nonce removed the accidental de-duplication that
     * used to occur when a resubmission reused a nonce and replaced the
     * original. Without this guard, a daemon retry becomes a second live
     * transaction that mines, reverts and burns gas.
     *
     * A failure to read the mempool is reported as "no pending", matching the
     * legacy: refusing to submit because the check itself failed would stall
     * the bridge on a provider hiccup.
     */
    async hasPendingTransactionTo(address: string): Promise<boolean> {
        try {
            const block = await this.getProvider().getBlock('pending', true);
            if (!block) return false;

            const target = address.toLowerCase();
            for (const tx of block.prefetchedTransactions) {
                if (tx.to?.toLowerCase() === target) return true;
            }
            return false;
        } catch {
            return false;
        }
    }

    /** Get network info */
    async getNetwork(): Promise<ethers.Network> {
        return this.getProvider().getNetwork();
    }

    /** Disconnect the provider and clean up heartbeat */
    async disconnect(): Promise<void> {
        // Marked first: an in-flight attemptReconnect() loop checks this and
        // would otherwise open a fresh socket after shutdown had completed.
        this.stopped = true;
        this.stopHeartbeat();
        await this.destroyProvider();
    }

    /**
     * Start WebSocket ping/pong heartbeat.
     *
     * The underlying ws.WebSocket supports the WebSocket protocol's native
     * ping/pong frames. We send a ping every `heartbeatIntervalMs`. If no
     * pong is received before the next ping fires, the connection is
     * considered stale and we force a reconnect via provider.destroy().
     */
    private startHeartbeat(): void {
        this.stopHeartbeat();
        this.pongReceived = true;

        if (!this.provider) return;

        const ws = this.provider.websocket;

        // Check that the underlying websocket actually supports ping/pong
        // (the ws library does; browser WebSocket does not)
        if (!('ping' in ws) || typeof (ws as RawWebSocket).ping !== 'function') {
            return;
        }

        const rawWs = ws as RawWebSocket;

        // Listen for pong responses
        rawWs.on('pong', () => {
            this.pongReceived = true;
        });

        this.heartbeatInterval = setInterval(() => {
            // readyState 1 === OPEN
            if (!this.provider || rawWs.readyState !== 1) {
                return;
            }

            if (!this.pongReceived) {
                // Missed pong — connection is stale
                log.warn('heartbeat timeout, no pong received; forcing reconnect');
                void this.handleStaleConnection();
                return;
            }

            this.pongReceived = false;
            rawWs.ping();
        }, this.options.heartbeatIntervalMs);
    }

    /** Stop the heartbeat interval */
    private stopHeartbeat(): void {
        if (this.heartbeatInterval) {
            clearInterval(this.heartbeatInterval);
            this.heartbeatInterval = null;
        }
    }

    /**
     * Handle a stale connection: destroy the provider and trigger reconnection.
     * provider.destroy() is the ethers-native way to release all resources.
     */
    private async handleStaleConnection(): Promise<void> {
        this.stopHeartbeat();
        await this.destroyProvider();

        if (this.options.autoReconnect && !this.reconnecting && !this.stopped) {
            void this.attemptReconnect();
        }
    }

    /**
     * Setup automatic reconnection on WebSocket close.
     * Uses ws EventEmitter .on('close') so we don't conflict with any
     * ethers-internal property handlers.
     */
    private setupReconnection(): void {
        if (!this.provider) return;

        const ws = this.provider.websocket;

        if ('on' in ws && typeof (ws as RawWebSocket).on === 'function') {
            // 'error' MUST have a listener. ws extends EventEmitter, and an
            // 'error' event with no listener is rethrown as an uncaught
            // exception, which takes the whole daemon down on any blip from
            // the Ethereum node. Reconnection is still driven by 'close',
            // which normally follows; this handler exists so the process
            // survives long enough to get there.
            (ws as RawWebSocket).on('error', (...args: unknown[]) => {
                const err = args[0];
                log.error('websocket error', {
                    message: err instanceof Error ? err.message : String(err),
                });
            });

            (ws as RawWebSocket).on('close', () => {
                if (!this.reconnecting && this.options.autoReconnect) {
                    void this.attemptReconnect();
                }
            });
        } else {
            // Fallback: use the onerror property for environments without .on()
            const prevOnError = ws.onerror;
            ws.onerror = (...args: unknown[]) => {
                if (prevOnError) prevOnError.call(ws, ...args);
                if (!this.reconnecting && this.options.autoReconnect) {
                    void this.attemptReconnect();
                }
            };
        }
    }

    /** Attempt to reconnect to the WebSocket */
    private async attemptReconnect(): Promise<void> {
        if (this.reconnecting || this.stopped) return;
        this.reconnecting = true;

        const escalateAfter = this.options.maxReconnectAttempts;

        try {
            // Retry until it works or disconnect() is called. A bridge keeper
            // whose Ethereum node restarts must come back on its own; giving
            // up converts a recoverable outage into a manual-restart incident.
            while (!this.isStopped) {
                this.reconnectAttempts++;
                log.info('reconnecting', { attempt: this.reconnectAttempts });

                try {
                    // openConnection(), not connect(): connect() resets the
                    // attempt counter that drives the backoff.
                    await this.openConnection(this.lastPrivateKey);
                    log.info('reconnected');
                    this.reconnectAttempts = 0;

                    // Notify listeners (e.g. EventListener) to re-subscribe.
                    // `reconnecting` stays true until these finish, so a close
                    // during re-subscription cannot start a second loop.
                    for (const cb of this.reconnectCallbacks) {
                        try {
                            await cb();
                        } catch (err) {
                            log.error('reconnect callback failed', {
                                message: err instanceof Error ? err.message : String(err),
                            });
                        }
                    }

                    return;
                } catch (err) {
                    log.warn('reconnection failed', {
                        attempt: this.reconnectAttempts,
                        message: err instanceof Error ? err.message : String(err),
                    });
                    if (this.reconnectAttempts === escalateAfter) {
                        log.error(
                            'still disconnected; the bridge is not processing while this persists',
                            {
                                attempts: escalateAfter,
                                retryIntervalMs: this.options.maxReconnectIntervalMs,
                            },
                        );
                    }
                    await new Promise((resolve) => setTimeout(resolve, this.backoffMs()));
                }
            }
        } finally {
            this.reconnecting = false;
        }
    }

    /**
     * Exponential backoff, capped. The previous fixed interval meant a node
     * down for an hour was hammered every 5 seconds for the whole hour.
     */
    private backoffMs(): number {
        const exponent = Math.max(0, this.reconnectAttempts - 1);
        const base = Math.max(MIN_RECONNECT_INTERVAL_MS, this.options.reconnectIntervalMs);
        const delay = base * 2 ** exponent;
        // 2 ** large is Infinity; Math.min then yields the cap.
        return Math.min(delay, this.options.maxReconnectIntervalMs);
    }
}

/**
 * EventListener — block and notarization event subscriptions.
 * Automatically re-subscribes after provider reconnection via
 * EthereumProvider's onReconnect callback.
 * Replaces the event watching logic in ethInteractor.js.
 */

import { ethers } from 'ethers';
import { EthereumProvider } from './EthereumProvider';
import { ContractManager } from './ContractManager';
import { INotarizationEvent } from './types';
import { createLogger } from '../utils/logger';

const logger = createLogger(undefined, { component: 'events' });

export type BlockHandler = (blockNumber: number) => void | Promise<void>;
export type NotarizationHandler = (event: INotarizationEvent) => void | Promise<void>;

/**
 * Topic hash of the delegator's notarization event.
 * TODO: derive from the ABI rather than hardcoding, once the event is named
 * in abi/VerusDelegator.json.
 */
const NEW_NOTARIZATION_TOPIC = '0x680ce19d19cb7479bae869cebd27efcca33f6f22a43fd4d52d6c62a64890b7fd';

export class EventListener {
    private provider: EthereumProvider;
    private contracts: ContractManager;
    private blockHandlers: BlockHandler[] = [];
    private notarizationHandlers: NotarizationHandler[] = [];
    private listening = false;
    private blockListener: ((blockNumber: number) => void) | null = null;
    private notarizationListener: ((log: ethers.Log) => void) | null = null;
    private notarizationFilter: ethers.EventFilter | null = null;

    constructor(provider: EthereumProvider, contracts: ContractManager) {
        this.provider = provider;
        this.contracts = contracts;

        // Re-subscribe after the provider reconnects. The old subscriptions
        // die with the old provider object, which openConnection() destroys,
        // so there is nothing to unsubscribe here — only to re-attach.
        this.provider.onReconnect(async () => {
            if (!this.listening) return;
            logger.info('re-subscribing after reconnect');
            this.listening = false;
            await this.start();
        });
    }

    /** Register a handler for new blocks */
    onBlock(handler: BlockHandler): void {
        this.blockHandlers.push(handler);
    }

    /** Register a handler for new notarization events */
    onNotarization(handler: NotarizationHandler): void {
        this.notarizationHandlers.push(handler);
    }

    /** Start listening for events */
    async start(): Promise<void> {
        if (this.listening) return;

        const ethProvider = this.provider.getProvider();

        // Keep references to exactly what was subscribed, so stop() can undo
        // exactly that. Anonymous listeners used to be unremovable, and the
        // notarization filter was never unsubscribed at all.
        this.blockListener = (blockNumber: number): void => {
            void this.dispatchBlock(blockNumber);
        };

        const delegator = this.contracts.getDelegator();
        this.notarizationFilter = {
            address: delegator.target,
            topics: [NEW_NOTARIZATION_TOPIC],
        };
        this.notarizationListener = (log: ethers.Log): void => {
            void this.dispatchNotarization(log);
        };

        await ethProvider.on('block', this.blockListener);
        try {
            await ethProvider.on(this.notarizationFilter, this.notarizationListener);
        } catch (err) {
            // Undo the block subscription. Leaving it attached would orphan it:
            // the next start() overwrites this.blockListener, so stop() could
            // never remove the first one and every block would dispatch twice.
            await ethProvider.off('block', this.blockListener);
            this.blockListener = null;
            this.notarizationListener = null;
            this.notarizationFilter = null;
            throw err;
        }

        // Set last: if either subscription throws, the listener is not left
        // marked as running, which previously made every later start() a no-op.
        this.listening = true;
    }

    /** Stop listening for events */
    async stop(): Promise<void> {
        if (!this.listening) return;
        this.listening = false;

        let ethProvider: ethers.WebSocketProvider;
        try {
            ethProvider = this.provider.getProvider();
        } catch {
            // Provider already torn down; nothing to unsubscribe from.
            this.blockListener = null;
            this.notarizationListener = null;
            this.notarizationFilter = null;
            return;
        }

        // Remove only our own listeners. removeAllListeners('block') took out
        // every block subscription on the shared provider, including any
        // registered elsewhere.
        if (this.blockListener) {
            await ethProvider.off('block', this.blockListener);
            this.blockListener = null;
        }
        if (this.notarizationFilter && this.notarizationListener) {
            await ethProvider.off(this.notarizationFilter, this.notarizationListener);
            this.notarizationListener = null;
            this.notarizationFilter = null;
        }
    }

    private async dispatchBlock(blockNumber: number): Promise<void> {
        for (const handler of this.blockHandlers) {
            try {
                await handler(blockNumber);
            } catch (err) {
                logger.error('block handler failed', {
                    message: err instanceof Error ? err.message : String(err),
                });
            }
        }
    }

    private async dispatchNotarization(log: ethers.Log): Promise<void> {
        const event: INotarizationEvent = {
            // The event carries no Verus height. Its data is a single 32-byte
            // word, and on VRSCTEST/Sepolia that word holds a hash, not a
            // height — e.g. 0x659ac57126a6a840…f2a3f1f7 in block 11467024.
            // abi/VerusDelegator.json declares no events at all, so there is
            // nothing to decode it against; the legacy subscribes to the same
            // topic and never reads the data either. Left at 0 rather than
            // decoded into a plausible-looking wrong number.
            verusHeight: 0,
            ethHeight: log.blockNumber,
            txid: log.transactionHash,
            blockHash: log.blockHash,
        };

        for (const handler of this.notarizationHandlers) {
            try {
                await handler(event);
            } catch (err) {
                logger.error('notarization handler failed', {
                    message: err instanceof Error ? err.message : String(err),
                });
            }
        }
    }
}

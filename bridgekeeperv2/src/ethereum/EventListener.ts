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

export type BlockHandler = (blockNumber: number) => void | Promise<void>;
export type NotarizationHandler = (event: INotarizationEvent) => void | Promise<void>;

/**
 * Topic hash of the delegator's notarization event.
 * TODO: derive from the ABI rather than hardcoding, once the event is named
 * in abi/VerusDelegator.json.
 */
const NEW_NOTARIZATION_TOPIC =
    '0x680ce19d19cb7479bae869cebd27efcca33f6f22a43fd4d52d6c62a64890b7fd';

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

        // Re-subscribe after the provider reconnects.
        this.provider.onReconnect(async () => {
            if (!this.listening) return;
            console.log('EventListener: re-subscribing after reconnect...');
            // Drop the references to the old socket's subscriptions before
            // attaching to the new one. Previously the flag was simply flipped
            // and start() called, which stacked a fresh set of listeners on
            // top of the stale ones on every reconnect.
            this.blockListener = null;
            this.notarizationListener = null;
            this.notarizationFilter = null;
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
        await ethProvider.on(this.notarizationFilter, this.notarizationListener);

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
                console.error('Block handler error:', err);
            }
        }
    }

    private async dispatchNotarization(log: ethers.Log): Promise<void> {
        const event: INotarizationEvent = {
            verusHeight: parseVerusHeight(log),
            ethHeight: log.blockNumber,
            txid: log.transactionHash,
            blockHash: log.blockHash,
        };

        for (const handler of this.notarizationHandlers) {
            try {
                await handler(event);
            } catch (err) {
                console.error('Notarization handler error:', err);
            }
        }
    }
}

/**
 * Read the notarized Verus height from the event payload.
 *
 * The height is the first 32-byte word of the log data. Previously this was
 * hardcoded to 0 behind a "parse from log.data or log.topics" comment, so
 * every consumer — including the log line BridgeService prints on each
 * notarization — reported height 0.
 */
function parseVerusHeight(log: ethers.Log): number {
    const data = log.data?.startsWith('0x') ? log.data.slice(2) : (log.data ?? '');
    if (data.length < 64) return 0;
    const height = BigInt('0x' + data.slice(0, 64));
    return height <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(height) : 0;
}

/**
 * EventListener subscription lifecycle.
 *
 * start() and stop() have to be inverses. They were not: stop() removed a
 * contract-level listener that was never added, while the provider-level
 * filter subscription start() created was never removed.
 */

import { describe, it, expect, vi } from 'vitest';
import { EventListener } from '../../src/ethereum/EventListener';
import { callArg } from '../helpers';

function makeHarness() {
    const on = vi.fn(async (..._args: unknown[]) => {});
    const off = vi.fn(async (..._args: unknown[]) => {});
    const removeAllListeners = vi.fn();
    const ethProvider = { on, off, removeAllListeners };

    let reconnectCb: (() => Promise<void>) | null = null;
    const provider = {
        getProvider: () => ethProvider,
        onReconnect: (cb: () => Promise<void>) => {
            reconnectCb = cb;
        },
    };
    const contracts = {
        getDelegator: () => ({ target: '0xdelegator', removeAllListeners: vi.fn() }),
    };

    const listener = new EventListener(provider as never, contracts as never);
    return { listener, on, off, removeAllListeners, triggerReconnect: () => reconnectCb?.() };
}

describe('EventListener', () => {
    it('subscribes to blocks and the notarization filter', async () => {
        const h = makeHarness();
        await h.listener.start();

        expect(h.on).toHaveBeenCalledTimes(2);
        expect(callArg(h.on, 0, 0)).toBe('block');
        expect(callArg(h.on, 1, 0)).toMatchObject({ address: '0xdelegator' });
    });

    it('removes exactly what it subscribed', async () => {
        const h = makeHarness();
        await h.listener.start();
        await h.listener.stop();

        expect(h.off).toHaveBeenCalledTimes(2);
        expect(callArg(h.off, 0, 0)).toBe('block');
        expect(callArg(h.off, 0, 1)).toBe(callArg(h.on, 0, 1));
        expect(callArg(h.off, 1, 0)).toBe(callArg(h.on, 1, 0));
        expect(callArg(h.off, 1, 1)).toBe(callArg(h.on, 1, 1));
    });

    it('does not remove other subscribers listeners', async () => {
        // removeAllListeners('block') took out every block subscription on the
        // shared provider, not just this one.
        const h = makeHarness();
        await h.listener.start();
        await h.listener.stop();

        expect(h.removeAllListeners).not.toHaveBeenCalled();
    });

    it('re-subscribes after a reconnect', async () => {
        const h = makeHarness();
        await h.listener.start();
        await h.triggerReconnect();

        // Two subscriptions per start, one reconnect => four.
        expect(h.on).toHaveBeenCalledTimes(4);
    });

    it('unsubscribes the block listener if the filter subscription fails', async () => {
        // Otherwise the block subscription is orphaned: the next start()
        // overwrites the stored reference, so stop() can never remove the
        // first one and every block dispatches twice.
        const h = makeHarness();
        h.on
            .mockImplementationOnce(async () => {})
            .mockImplementationOnce(async () => {
                throw new Error('subscription refused');
            });

        await expect(h.listener.start()).rejects.toThrow(/subscription refused/);

        expect(h.off).toHaveBeenCalledTimes(1);
        expect(callArg(h.off, 0, 0)).toBe('block');
        expect(callArg(h.off, 0, 1)).toBe(callArg(h.on, 0, 1));
    });

    it('stays stoppable when the provider is already gone', async () => {
        const h = makeHarness();
        await h.listener.start();
        // Simulate shutdown ordering where the provider went first.
        const listener = h.listener as unknown as { provider: { getProvider: () => never } };
        listener.provider.getProvider = () => {
            throw new Error('Provider not connected');
        };

        await expect(h.listener.stop()).resolves.toBeUndefined();
    });
});

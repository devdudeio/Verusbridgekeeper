/**
 * EthereumProvider connection lifecycle.
 *
 * The daemon's liveness depends entirely on this class and it had no tests.
 * These drive it through an injected provider factory, so there is no network
 * and no real timers.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EthereumProvider } from '../../src/ethereum/EthereumProvider';

/** Minimal stand-in for the raw ws socket that setupReconnection() wires up. */
class FakeSocket {
    listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
    readyState = 1;

    on(event: string, cb: (...args: unknown[]) => void): this {
        (this.listeners[event] ??= []).push(cb);
        return this;
    }

    removeAllListeners(event?: string): this {
        if (event) delete this.listeners[event];
        else this.listeners = {};
        return this;
    }

    emit(event: string, ...args: unknown[]): void {
        for (const cb of this.listeners[event] ?? []) cb(...args);
    }

    // startHeartbeat() skips ping/pong when this is absent, which is what we
    // want here — the heartbeat is not under test.
}

interface FakeProvider {
    websocket: FakeSocket;
    getBlockNumber: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
}

/** A provider whose readiness call can be made to succeed or fail. */
function fakeProvider(opts: { healthy: boolean }): {
    provider: FakeProvider;
    socket: FakeSocket;
    destroyed: () => number;
} {
    const socket = new FakeSocket();
    let destroyCount = 0;
    const provider = {
        websocket: socket,
        getBlockNumber: vi.fn(async () => {
            if (!opts.healthy) throw new Error('connect ECONNREFUSED');
            return 1;
        }),
        destroy: vi.fn(async () => {
            destroyCount++;
        }),
    };
    return { provider, socket, destroyed: () => destroyCount };
}

describe('EthereumProvider connection lifecycle', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('fails to connect when the endpoint never answers', async () => {
        // Regression: `await provider.ready` awaited a boolean getter, so a
        // dead endpoint reported a successful connection.
        const { provider } = fakeProvider({ healthy: false });
        const eth = new EthereumProvider(
            { url: 'ws://unused', autoReconnect: false },
            () => provider as never,
        );

        await expect(eth.connect()).rejects.toThrow(/ECONNREFUSED/);
    });

    it('times out rather than hanging on a socket that never replies', async () => {
        const socket = new FakeSocket();
        const provider = {
            websocket: socket,
            getBlockNumber: vi.fn(() => new Promise(() => {})), // never settles
            destroy: vi.fn(async () => {}),
        };
        const eth = new EthereumProvider(
            { url: 'ws://unused', autoReconnect: false, connectTimeoutMs: 5_000 },
            () => provider as never,
        );

        const connecting = eth.connect();
        const assertion = expect(connecting).rejects.toThrow(/Timed out/);
        await vi.advanceTimersByTimeAsync(5_000);
        await assertion;
    });

    it('destroys the previous provider instead of leaking it', async () => {
        const first = fakeProvider({ healthy: true });
        const second = fakeProvider({ healthy: true });
        let call = 0;
        const eth = new EthereumProvider(
            { url: 'ws://unused', autoReconnect: false },
            () => (call++ === 0 ? first.provider : second.provider) as never,
        );

        await eth.connect();
        expect(first.destroyed()).toBe(0);
        await eth.connect();
        expect(first.destroyed()).toBe(1);
    });

    it('escalates but keeps retrying past maxReconnectAttempts', async () => {
        // The keeper must not give up on an outage. An earlier revision of
        // this fix stopped after maxReconnectAttempts, which left the process
        // alive but permanently offline: reconnectAttempts stayed at the cap,
        // so every later 'close' found the loop condition already false and
        // returned immediately. A node restart then needed a human.
        const healthy = fakeProvider({ healthy: true });
        const dead = fakeProvider({ healthy: false });
        let call = 0;
        const eth = new EthereumProvider(
            {
                url: 'ws://unused',
                autoReconnect: true,
                maxReconnectAttempts: 3,
                reconnectIntervalMs: 10,
                maxReconnectIntervalMs: 40,
            },
            () => (call++ === 0 ? healthy.provider : dead.provider) as never,
        );

        await eth.connect();
        const errors: string[] = [];
        vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
            errors.push(a.join(' '));
        });
        vi.spyOn(console, 'log').mockImplementation(() => {});

        healthy.socket.emit('close');
        await vi.advanceTimersByTimeAsync(2_000);

        // Structured record: message plus the attempt count as a field.
        expect(
            errors.some((e) => e.includes('still disconnected') && e.includes('"attempts":3')),
        ).toBe(true);
        // Well past the escalation threshold, still trying.
        expect(dead.provider.getBlockNumber.mock.calls.length).toBeGreaterThan(3);
    });

    it('recovers when the node returns long after the escalation threshold', async () => {
        const healthy = fakeProvider({ healthy: true });
        const flaky = { healthy: false };
        const recovered = fakeProvider(flaky);
        let call = 0;
        const eth = new EthereumProvider(
            {
                url: 'ws://unused',
                autoReconnect: true,
                maxReconnectAttempts: 2,
                reconnectIntervalMs: 10,
                maxReconnectIntervalMs: 40,
            },
            () => (call++ === 0 ? healthy.provider : recovered.provider) as never,
        );

        await eth.connect();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(console, 'log').mockImplementation(() => {});

        healthy.socket.emit('close');
        await vi.advanceTimersByTimeAsync(1_000); // burn through the budget

        flaky.healthy = true; // the node comes back
        await vi.advanceTimersByTimeAsync(1_000);

        expect(await eth.isOnline()).toBe(true);
    });

    it('reports unhealthy rather than hanging on a socket that never replies', async () => {
        // isOnline() drives the health path and every getexports. An
        // unbounded getBlockNumber() on a half-open socket meant asking
        // whether the keeper was healthy could hang indefinitely.
        const socket = new FakeSocket();
        const provider = {
            websocket: socket,
            getBlockNumber: vi
                .fn()
                .mockResolvedValueOnce(1) // connect() succeeds
                .mockImplementation(() => new Promise(() => {})), // then never settles
            destroy: vi.fn(async () => {}),
        };
        const eth = new EthereumProvider(
            { url: 'ws://unused', autoReconnect: false },
            () => provider as never,
        );
        await eth.connect();

        const probe = eth.isOnline(1_000);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await probe).toBe(false);
    });

    it('never puts the private key in an error message', async () => {
        // ethers embeds the offending value in its INVALID_ARGUMENT message,
        // so a malformed key used to be echoed verbatim into console.error.
        const { provider } = fakeProvider({ healthy: true });
        const eth = new EthereumProvider(
            { url: 'ws://unused', autoReconnect: false },
            () => provider as never,
        );
        const secret = 'deadbeef'.repeat(7); // wrong length, still key-shaped

        await expect(eth.connect(secret)).rejects.toThrow(/Invalid private key/);
        await expect(eth.connect(secret)).rejects.not.toThrow(new RegExp(secret));
    });

    it('does not reconnect after disconnect()', async () => {
        const healthy = fakeProvider({ healthy: true });
        const dead = fakeProvider({ healthy: false });
        let call = 0;
        const eth = new EthereumProvider(
            { url: 'ws://unused', autoReconnect: true, reconnectIntervalMs: 10 },
            () => (call++ === 0 ? healthy.provider : dead.provider) as never,
        );

        await eth.connect();
        await eth.disconnect();

        healthy.socket.emit('close');
        await vi.advanceTimersByTimeAsync(1_000);

        expect(dead.provider.getBlockNumber).not.toHaveBeenCalled();
    });
});

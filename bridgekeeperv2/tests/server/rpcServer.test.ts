/**
 * RpcServer — trust boundary T1.
 *
 * Drives a real http.Server on an ephemeral port with real requests; no
 * mocking of the transport, because the defects that mattered here were in
 * how status codes and envelopes were chosen.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as http from 'http';
import { RpcServer } from '../../src/server/RpcServer';
import { RpcRouter } from '../../src/server/RpcRouter';
import { at } from '../helpers';

const USER = 'user';
const PASS = 'pass';

interface Reply {
    status: number;
    body: Record<string, unknown>;
}

function call(
    port: number,
    payload: unknown,
    auth: string = `${USER}:${PASS}`,
    extraHeaders: Record<string, string> = {},
): Promise<Reply> {
    return new Promise((resolve, reject) => {
        const data = JSON.stringify(payload);
        const req = http.request(
            {
                host: '127.0.0.1',
                port,
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(data),
                    Authorization: 'Basic ' + Buffer.from(auth).toString('base64'),
                    ...extraHeaders,
                },
            },
            (res) => {
                let body = '';
                res.on('data', (c) => (body += c));
                res.on('end', () => {
                    // The 401 path answers with plain text, not JSON.
                    let parsed: Record<string, unknown> = {};
                    try {
                        parsed = body ? JSON.parse(body) : {};
                    } catch {
                        parsed = { raw: body };
                    }
                    resolve({ status: res.statusCode ?? 0, body: parsed });
                });
            },
        );
        req.on('error', reject);
        req.write(data);
        req.end();
    });
}

describe('RpcServer error envelope', () => {
    let server: RpcServer;
    let port: number;

    beforeEach(async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(console, 'log').mockImplementation(() => {});

        const router = new RpcRouter();
        router.register(
            { method: 'ok', handle: async () => ({ value: 42 }) },
            {
                method: 'throws',
                handle: async () => {
                    throw new Error('boom');
                },
            },
            {
                method: 'inband',
                handle: async () => ({ error: true, message: 'Notarization reverted' }),
            },
        );

        server = new RpcServer(router, {
            port: 0,
            userpass: `${USER}:${PASS}`,
            allowIp: '127.0.0.1',
            requestTimeoutMs: 5_000,
            debug: false,
        });
        await server.listen();
        port = server.boundPort;
    });

    afterEach(async () => {
        await server.close();
        vi.restoreAllMocks();
    });

    it('answers a successful call 200 with a result', async () => {
        const r = await call(port, { method: 'ok', params: [] });
        expect(r.status).toBe(200);
        expect(r.body).toEqual({ result: { value: 42 } });
    });

    it('answers a handler that threw 500, with a result-shaped error', async () => {
        // The legacy always returns a `result` key. The router's own
        // {error:{code,message}} shape has none, so the daemon could not
        // read it.
        const r = await call(port, { method: 'throws', params: [] });
        expect(r.status).toBe(500);
        expect(r.body).toEqual({ result: { error: true, message: 'boom' } });
    });

    it('answers an in-band handler error 402, not 200', async () => {
        // The regression this fixes: the status check looked at the
        // top-level `error` key, which the router sets only when a handler
        // throws. A handler that *returns* {error:true} — as the notarization
        // and import handlers do on revert — was answered 200, so a bridge
        // that never notarized looked healthy.
        const r = await call(port, { method: 'inband', params: [] });
        expect(r.status).toBe(402);
        expect(r.body).toEqual({
            result: { error: true, message: 'Notarization reverted' },
        });
    });

    it('answers an unknown method 500 rather than silently succeeding', async () => {
        const r = await call(port, { method: 'nosuchmethod', params: [] });
        expect(r.status).toBe(500);
        expect((r.body['result'] as { error: boolean }).error).toBe(true);
    });

    it('rejects a wrong credential with 401', async () => {
        const r = await call(port, { method: 'ok', params: [] }, 'user:wrong');
        expect(r.status).toBe(401);
    });

    it('ignores x-forwarded-for when deciding whether the peer is allowed', async () => {
        // The header was trusted ahead of the socket address, so any client
        // could claim to be the allowlisted one. The request below comes from
        // 127.0.0.1 and claims to be 10.0.0.1: the claim must not matter, in
        // either direction.
        const spoofedAsAllowed = await call(port, { method: 'ok', params: [] }, `${USER}:${PASS}`, {
            'X-Forwarded-For': '10.0.0.1',
        });
        expect(spoofedAsAllowed.status).toBe(200);
    });

    it('logs a failure instead of swallowing it', async () => {
        await call(port, { method: 'inband', params: [] });
        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('Notarization reverted'),
        );
    });
});

describe('RpcServer debug logging', () => {
    it('does not print key-shaped material from request params', async () => {
        // Debug mode used to console.log the full params of every request.
        // For submitacceptednotarization that is the notary signatures.
        const written: string[] = [];
        vi.spyOn(console, 'log').mockImplementation((l: unknown) => void written.push(String(l)));
        vi.spyOn(console, 'error').mockImplementation((l: unknown) => void written.push(String(l)));

        const router = new RpcRouter();
        router.register({ method: 'ok', handle: async () => ({ value: 1 }) });
        const server = new RpcServer(router, {
            port: 0,
            userpass: `${USER}:${PASS}`,
            allowIp: '127.0.0.1',
            debug: true,
        });
        await server.listen();

        const secret = 'b'.repeat(64);
        await call(server.boundPort, {
            method: 'ok',
            params: [{ privatekey: secret, signature: secret }],
        });
        await server.close();
        vi.restoreAllMocks();

        expect(written.join('\n')).not.toContain(secret);
    });
});

describe('RpcServer queue and timeout', () => {
    let server: RpcServer;
    let port: number;
    let release: (() => void) | null = null;

    beforeEach(async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(console, 'log').mockImplementation(() => {});

        const router = new RpcRouter();
        router.register(
            {
                method: 'slow',
                handle: () =>
                    new Promise((resolve) => {
                        release = () => resolve({ done: true });
                    }),
            },
            { method: 'ok', handle: async () => ({ value: 1 }) },
        );

        server = new RpcServer(router, {
            port: 0,
            userpass: `${USER}:${PASS}`,
            allowIp: '127.0.0.1',
            requestTimeoutMs: 250,
            maxQueueLength: 2,
            debug: false,
        });
        await server.listen();
        port = server.boundPort;
    });

    afterEach(async () => {
        release?.();
        release = null;
        await server.close();
        vi.restoreAllMocks();
    });

    it('fails a handler that exceeds the request timeout', async () => {
        const r = await call(port, { method: 'slow', params: [] });
        expect(r.status).toBe(500);
        expect((r.body['result'] as { message: string }).message).toMatch(/Handler timeout/);
    });

    it('sheds load instead of queueing without bound', async () => {
        // One in flight plus maxQueueLength waiting; anything beyond that is
        // rejected rather than accepted and left to rot behind a full queue.
        const all = Array.from({ length: 6 }, () => call(port, { method: 'slow', params: [] }));
        const results = await Promise.all(all);

        const shed = results.filter((r) => r.status === 503);
        expect(shed.length).toBeGreaterThan(0);
        expect((at(shed, 0).body['result'] as { message: string }).message).toMatch(/busy/);

        // The ones that were accepted fail on the handler timeout, not by
        // hanging forever.
        expect(results.filter((r) => r.status === 500).length).toBeGreaterThan(0);
    });

    it('does not leave a timer pending after a fast response', async () => {
        // The losing race timer used to be left running for its full
        // duration on every request.
        const before = process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
        await call(port, { method: 'ok', params: [] });
        await new Promise((r) => setTimeout(r, 20));
        const after = process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
        expect(after).toBeLessThanOrEqual(before);
    });
});

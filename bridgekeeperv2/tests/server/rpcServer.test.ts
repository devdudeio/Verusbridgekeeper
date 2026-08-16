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

const USER = 'user';
const PASS = 'pass';

interface Reply {
    status: number;
    body: Record<string, unknown>;
}

function call(port: number, payload: unknown, auth = `${USER}:${PASS}`): Promise<Reply> {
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
            { method: 'throws', handle: async () => { throw new Error('boom'); } },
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
        expect((r.body.result as { error: boolean }).error).toBe(true);
    });

    it('rejects a wrong credential with 401', async () => {
        const r = await call(port, { method: 'ok', params: [] }, 'user:wrong');
        expect(r.status).toBe(401);
    });

    it('logs a failure instead of swallowing it', async () => {
        await call(port, { method: 'inband', params: [] });
        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('Notarization reverted'),
        );
    });
});

/**
 * RpcServer — HTTP RPC server with Basic Auth and serial request queue.
 * Replaces the http.createServer + async.queue from the original index.js.
 */

import * as http from 'http';
import { timingSafeEqual } from 'crypto';
import { RpcRouter } from './RpcRouter';
import { IServerConfig, IRpcRequest, IRpcResponse } from './types';
import { createLogger, ILogger } from '../utils/logger';

/**
 * Normalise an address for comparison: strip the IPv4-mapped IPv6 prefix and
 * treat the IPv6 loopback as equivalent to the IPv4 one. Without the latter a
 * daemon connecting over ::1 was rejected by an allowlist of 127.0.0.1.
 */
function normaliseIp(addr: string): string {
    let ip = addr.trim();
    if (ip.startsWith('::ffff:')) ip = ip.slice(7);
    if (ip === '::1') ip = '127.0.0.1';
    return ip;
}

/** Compare two strings without leaking their common prefix length by timing. */
function timingSafeEqualStr(a: string, b: string): boolean {
    const ba = Buffer.from(a, 'utf8');
    const bb = Buffer.from(b, 'utf8');
    // timingSafeEqual requires equal lengths; comparing digests keeps the
    // comparison itself constant-time regardless of input length.
    if (ba.length !== bb.length) {
        // Still do a comparison so the failure path costs roughly the same.
        timingSafeEqual(ba, ba);
        return false;
    }
    return timingSafeEqual(ba, bb);
}

/** Rolling buffer for recent log entries */
const MAX_LOG_ENTRIES = 20;

/**
 * Requests waiting for the serial worker before new ones are shed.
 * Anything beyond this will have timed out on the client before it is
 * reached, so queueing it only consumes memory and a socket.
 */
const DEFAULT_MAX_QUEUE_LENGTH = 64;

/** How long a single handler may run before the request fails. */
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

/** How long shutdown waits for in-flight connections before forcing them. */
const DEFAULT_SHUTDOWN_GRACE_MS = 5_000;

export class RpcServer {
    private server: http.Server;
    private router: RpcRouter;
    private config: IServerConfig;
    private log: ILogger;
    private requestCounter = 0;
    private logs: string[] = [];
    private queue: Array<{
        request: http.IncomingMessage;
        response: http.ServerResponse;
        body: string;
    }> = [];
    private processing = false;

    constructor(router: RpcRouter, config: IServerConfig, logger?: ILogger) {
        this.router = router;
        this.config = config;
        this.log = logger ?? createLogger(config.debug ? 'debug' : 'info', { component: 'rpc' });
        this.server = http.createServer(this.handleRequest.bind(this));
    }

    /** Start listening on the configured port */
    listen(): Promise<void> {
        return new Promise((resolve) => {
            this.server.listen(this.config.port, () => {
                this.addLog(`Bridgekeeper started listening on port: ${this.config.port}`);
                resolve();
            });
        });
    }

    /**
     * Stop the server.
     *
     * server.close() only stops accepting and then waits for every open
     * connection to end by itself. With HTTP keep-alive that can be never, so
     * shutdown would hang indefinitely. Idle sockets are closed immediately
     * and the rest are given a grace period before being destroyed.
     */
    close(graceMs = DEFAULT_SHUTDOWN_GRACE_MS): Promise<void> {
        return new Promise((resolve, reject) => {
            let settled = false;
            const finish = (err?: Error): void => {
                if (settled) return;
                settled = true;
                clearTimeout(graceTimer);
                if (err) reject(err);
                else {
                    this.addLog('Bridgekeeper stopped');
                    resolve();
                }
            };

            const graceTimer = setTimeout(() => {
                this.addLog(`Forcing shutdown after ${graceMs} ms`);
                this.server.closeAllConnections();
                finish();
            }, graceMs);
            // Do not hold the process open just to wait for the grace period.
            graceTimer.unref();

            this.server.close((err) => finish(err ?? undefined));

            // Connections sitting idle between keep-alive requests will never
            // end on their own; in-flight ones are left to finish.
            this.server.closeIdleConnections();
        });
    }

    /** Whether the server is listening */
    get isListening(): boolean {
        return this.server.listening;
    }

    /**
     * The port actually bound. Differs from the configured port when 0 was
     * requested, which is how tests get an ephemeral port.
     */
    get boundPort(): number {
        const addr = this.server.address();
        return addr && typeof addr === 'object' ? addr.port : this.config.port;
    }

    /** Recent log entries */
    get recentLogs(): string[] {
        return [...this.logs];
    }

    /** Handle incoming HTTP requests — auth + method check + body parsing */
    private handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
        // Auth check
        const authHeader = req.headers.authorization || '';
        const userpass = Buffer.from(authHeader.split(' ')[1] || '', 'base64').toString();

        // The peer address comes from the socket, never from a header.
        // x-forwarded-for was trusted ahead of it, and any client can set
        // that header, so the allowlist could be defeated by asking to be
        // somewhere else. There is no proxy in this deployment to make the
        // header trustworthy.
        const ip = normaliseIp(req.socket.remoteAddress ?? '');
        const allowed = normaliseIp(this.config.allowIp);

        if (!timingSafeEqualStr(userpass, this.config.userpass) || ip !== allowed) {
            res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="nope"' });
            res.end('HTTP Error 401 Unauthorized: Access is denied');
            return;
        }

        if (req.method !== 'POST') {
            res.writeHead(200, 'OK', { 'Content-Type': 'application/json' });
            res.end();
            return;
        }

        // Collect POST body
        let body = '';
        req.on('data', (chunk: Buffer) => {
            body += chunk;
            if (body.length > 1e6) {
                body = '';
                res.writeHead(413, { 'Content-Type': 'text/plain' });
                res.end();
                req.socket.destroy();
            }
        });

        req.on('end', () => {
            this.enqueue(req, res, body);
        });
    }

    /** Add a request to the serial processing queue */
    private enqueue(
        request: http.IncomingMessage,
        response: http.ServerResponse,
        body: string,
    ): void {
        // Shed load rather than growing without bound. Requests are processed
        // one at a time, so an unbounded queue under load just accumulates
        // work that will already have timed out by the time it is reached,
        // while holding every socket and body in memory.
        const maxQueued = this.config.maxQueueLength ?? DEFAULT_MAX_QUEUE_LENGTH;
        if (this.queue.length >= maxQueued) {
            this.addLog(`Error: queue full (${maxQueued}), rejecting request`);
            this.log.warn('queue full, shedding request', { maxQueued });
            this.send(response, 503, {
                result: { error: true, message: 'Bridgekeeper busy, try again' },
            });
            return;
        }

        this.queue.push({ request, response, body });
        void this.processQueue();
    }

    /** Process queued requests one at a time */
    private async processQueue(): Promise<void> {
        if (this.processing) return;
        this.processing = true;

        try {
            while (this.queue.length > 0) {
                const task = this.queue.shift()!;

                // The peer may have given up while this waited its turn.
                // Running the handler anyway costs an Ethereum round trip and
                // writes to a socket nobody is reading.
                //
                // Test the response, never the request: Node marks a fully
                // consumed IncomingMessage as destroyed once its body has been
                // read, so `request.destroyed` is true for every queued
                // request and would drop all of them.
                if (task.response.writableEnded || task.response.destroyed) {
                    this.addLog('Dropped a queued request whose client had gone');
                    this.log.warn('dropped a queued request; client had disconnected');
                    continue;
                }

                await this.processRequest(task.response, task.body);
            }
        } finally {
            // Without this, a throw escaping processRequest would strand the
            // flag and the queue would never be drained again.
            this.processing = false;
        }
    }

    /** Process a single RPC request with timeout protection */
    private async processRequest(
        response: http.ServerResponse,
        body: string,
    ): Promise<void> {
        // One timeout, not two. There used to be an outer 20 s timer as well
        // as a 15 s race inside; the race always won, so the outer timer's
        // 504 path was unreachable and its only effect was to keep a timer
        // alive for every request.
        let responseSent = false;
        const timeoutMs = this.config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
        // Replaced with a correlated child logger once the method is known.
        let log: ILogger = this.log;

        try {
            const rpcRequest: IRpcRequest = JSON.parse(body);
            const method = rpcRequest.method;
            log = this.log.child({ reqId: `r${++this.requestCounter}`, method });

            // getinfo and getcurrency are polled constantly; keep them at
            // debug so the log still shows what the bridge actually did.
            if (method !== 'getinfo' && method !== 'getcurrency') {
                log.info('rpc request');
                this.addLog(`Command: ${method}`);
            } else {
                log.debug('rpc request');
            }

            // Debug mode used to console.log the full params, which for
            // submitacceptednotarization means every notary signature. The
            // logger redacts before writing.
            if (this.config.debug) {
                log.debug('rpc request params', { params: rpcRequest.params });
            }

            // Race the handler against the request timeout. The loser's timer
            // is cleared in the finally below: it used to be left running, so
            // every slow request leaked a pending timer for its full duration.
            let raceTimer: ReturnType<typeof setTimeout> | undefined;
            let result: unknown;
            try {
                result = await Promise.race([
                    this.router.dispatch(method, rpcRequest.params),
                    new Promise<never>((_resolve, reject) => {
                        raceTimer = setTimeout(
                            () => reject(new Error(`Handler timeout after ${timeoutMs} ms`)),
                            timeoutMs,
                        );
                    }),
                ]);
            } finally {
                if (raceTimer) clearTimeout(raceTimer);
            }

            // responseSent is set from the timeout callback below, which the
            // rule's flow analysis does not follow across the await. The flag
            // is what stops a late handler answering a request the timeout
            // already answered.
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
            if (!responseSent) {
                responseSent = true;
                const rpcResponse = result as IRpcResponse;

                // In debug mode, log the full response data
                if (this.config.debug) {
                    log.debug('rpc response', { response: rpcResponse });
                }

                // A handler that threw: the router reports it out of band.
                // The daemon expects the legacy envelope, which always has a
                // `result` key, so translate rather than forwarding the
                // router's shape.
                if (rpcResponse.error) {
                    const message = rpcResponse.error.message;
                    log.error('rpc handler threw', { status: 500, message });
                    this.addLog(`Error: ${method}: ${message}`);
                    this.send(response, 500, { result: { error: true, message } });
                    return;
                }

                // A handler that returned an in-band error. This is the case
                // that used to be answered 200: the check looked at the
                // top-level `error` key, which the router sets only when a
                // handler throws, so a returned {error:true} slipped through
                // as success and a failing bridge looked healthy.
                const inner = rpcResponse.result as { error?: unknown; message?: unknown } | undefined;
                if (inner && typeof inner === 'object' && inner.error) {
                    const message = typeof inner.message === 'string' ? inner.message : 'unknown';
                    log.error('rpc handler returned an error', { status: 402, message });
                    this.addLog(`Error: ${method}: ${message}`);
                    this.send(response, 402, rpcResponse);
                    return;
                }

                this.send(response, 200, rpcResponse);
            }
        } catch (err: unknown) {
            if (!responseSent) {
                responseSent = true;
                const message = err instanceof Error ? err.message : 'Unknown error';
                log.error('rpc request failed', { status: 500, message });
                this.addLog(`Error: ${message}`);
                this.send(response, 500, { result: { error: true, message } });
            }
        }
    }

    /** Write a JSON response, tolerating a socket the peer already closed. */
    private send(response: http.ServerResponse, status: number, body: unknown): void {
        // Serialise BEFORE touching the response. JSON.stringify throws on a
        // bigint — and a contract return value reaching the wire unconverted
        // is exactly the kind of thing that happens here — so writing the
        // head first left a response with headers, no body and no end(),
        // hanging the client until its own timeout and defeating the
        // idle-connection sweep on shutdown.
        let payload: string;
        let code = status;
        try {
            payload = JSON.stringify(body);
        } catch (err) {
            this.log.error('failed to serialise rpc response', {
                message: err instanceof Error ? err.message : String(err),
            });
            code = 500;
            payload = JSON.stringify({
                result: { error: true, message: 'Response could not be serialised' },
            });
        }

        try {
            response.writeHead(code, { 'Content-Type': 'application/json' });
            response.write(payload);
        } catch (err) {
            this.log.error('failed to write rpc response', {
                message: err instanceof Error ? err.message : String(err),
            });
        } finally {
            // Always close the exchange, whatever happened above.
            try {
                response.end();
            } catch {
                // Socket already gone; nothing to release.
            }
        }
    }

    /** Add a timestamped log entry to the rolling buffer */
    private addLog(message: string): void {
        const timestamp = new Date().toLocaleString();
        this.logs.push(`${timestamp} ${message}`);
        if (this.logs.length > MAX_LOG_ENTRIES) {
            this.logs = this.logs.slice(-MAX_LOG_ENTRIES);
        }
    }
}

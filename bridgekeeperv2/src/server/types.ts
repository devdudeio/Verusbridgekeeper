/**
 * RPC server type definitions.
 */

/** JSON-RPC request envelope */
export interface IRpcRequest {
    jsonrpc?: string;
    id?: number | string;
    method: string;
    params?: unknown[];
}

/** JSON-RPC response envelope */
export interface IRpcResponse<T = unknown> {
    jsonrpc?: string;
    id?: number | string;
    result?: T;
    error?: IRpcError;
}

/** JSON-RPC error */
export interface IRpcError {
    code?: number;
    message: string;
    data?: unknown;
}

// IRpcHandler now lives in types/rpc.ts: the domain needs it, and the domain
// should not import the transport layer to get its core contract.
export type { IRpcHandler } from '../types/rpc';

/** Server configuration for the HTTP RPC server */
export interface IServerConfig {
    port: number;
    userpass: string;
    allowIp: string;
    /** How long a single handler may run before the request fails. Default 15000. */
    requestTimeoutMs?: number;
    /** Requests allowed to wait for the serial worker before shedding. Default 64. */
    maxQueueLength?: number;
    /** When true, log full request params and response data to console */
    debug?: boolean;
}

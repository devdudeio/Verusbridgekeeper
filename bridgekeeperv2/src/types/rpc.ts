/**
 * The RPC handler contract.
 *
 * Lives in types/ rather than server/ because every handler in bridge/ needs
 * it, and importing the transport module to obtain the domain's core
 * interface inverts the dependency: the domain should not know that requests
 * arrive over HTTP.
 */

/** A method the RPC router can dispatch to. */
export interface IRpcHandler<TParams = unknown, TResult = unknown> {
    readonly method: string;
    handle(params: TParams): Promise<TResult>;
}

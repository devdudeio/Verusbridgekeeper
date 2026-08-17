/**
 * Ethereum module type definitions.
 */

/** Options for provider connection */
export interface IProviderOptions {
    /** WebSocket URL */
    url: string;
    /** Reconnect on disconnect */
    autoReconnect?: boolean;
    /** Reconnection attempt interval in ms */
    reconnectIntervalMs?: number;
    /**
     * Number of failed attempts after which reconnection is escalated in the
     * log. Reconnection itself does NOT stop: a keeper that gives up turns a
     * recoverable node restart into a manual-restart incident.
     */
    maxReconnectAttempts?: number;
    /** Interval between WebSocket ping frames (ms). Default: 30000 */
    heartbeatIntervalMs?: number;
    /** Transaction confirmation timeout (ms) for tx.wait(). Default: 120000 */
    txConfirmTimeoutMs?: number;
    /** How long a new connection has to answer a call before it counts as failed (ms). Default: 15000 */
    connectTimeoutMs?: number;
    /** Upper bound on the exponential reconnect backoff (ms). Default: 60000 */
    maxReconnectIntervalMs?: number;
}

/** Delegator sub-contract addresses (from getContractInfo()) */
export interface IDelegatorContracts {
    tokenManager: string;
    verusSerializer: string;
    verusProof: string;
    verusCrossChainExport: string;
    verusNotarizer: string;
    createExport: string;
    verusNotaryTools: string;
    exportManager: string;
    submitImports: string;
    notarizationSerializer: string;
    upgradeManager: string;
}

/** Result from a submitted transaction */
export interface ITransactionResult {
    hash: string;
    blockNumber: number;
    gasUsed: bigint;
    status: number;
}

/** Notarization event data from contract */
export interface INotarizationEvent {
    verusHeight: number;
    ethHeight: number;
    txid: string;
    blockHash: string;
}

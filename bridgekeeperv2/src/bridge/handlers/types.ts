/**
 * Bridge handler type definitions.
 */

import type {
    IProviderPort,
    IContractsPort,
    ITxSenderPort,
    ICachePort,
    IConfigPort,
} from './ports';


/** Result from getinfo handler */
export interface IGetInfoResult {
    version: string;
    name: string;
    blocks: number;
    tiptime: number;
    chainid: string;
    longestchain: number;
}

/** Result from getcurrency handler */
export interface IGetCurrencyResult {
    currencyid: string;
    currencyidhex: string;
    parent: string;
    name: string;
    currencystate: unknown;
    bestcurrencystate: unknown;
}

/** Result from getexports handler */
export interface IGetExportsResult {
    height: number;
    txid: string;
    txoutnum: number;
    exportinfo: ICrossChainExportInfo;
    partialtransactionproof: string;
    transfers: IOutboundTransfer[];
}

/** Cross-chain export info (JSON-ready format for Verus daemon) */
export interface ICrossChainExportInfo {
    version: number;
    flags: number;
    sourcesystemid: string;
    hashtransfers: string;
    destinationsystemid: string;
    destinationcurrencyid: string;
    sourceheightstart: number;
    sourceheightend: number;
    numinputs: number;
    totalamounts: Array<{ currency: string; amount: string }>;
    totalfees: Array<{ currency: string; amount: string }>;
    totalburned: Array<{ currency: string; amount: number }>;
    rewardaddress: string;
    firstinput: number;
}

/** Outbound transfer in Verus daemon JSON format */
export interface IOutboundTransfer {
    version: number;
    currencyvalues: Record<string, string>;
    flags: number;
    exportto?: string;
    feecurrencyid: string;
    fees: string;
    destinationcurrencyid: string;
    via?: string;
    destination: IOutboundDestination;
}

/** Transfer destination in Verus daemon JSON format */
export interface IOutboundDestination {
    type: number;
    address: string;
    gateway?: string;
    fees?: number;
    auxdests?: Array<{ type: number; address: string }>;
}

/** Raw contract export set returned from getReadyExportsByRange */
export interface IContractExportSet {
    exportHash: string;
    prevExportHash: string;
    startHeight: bigint;
    endHeight: bigint;
    transfers: IContractTransfer[];
}

/** Raw contract transfer struct from CReserveTransfer */
export interface IContractTransfer {
    version: number;
    currencyvalue: { currency: string; amount: bigint };
    flags: number;
    feecurrencyid: string;
    fees: bigint;
    destination: { destinationtype: number; destinationaddress: string };
    destcurrencyid: string;
    destsystemid: string;
    secondreserveid: string;
}

/**
 * Result from the getbestproofroot handler.
 *
 * The shape is dictated by what the Verus daemon reads, which is what the
 * legacy keeper returns: bestindex and validindexes are top-level siblings of
 * the two proof roots, not nested inside a `proofroots` array.
 */
export interface IGetBestProofRootResult {
    bestindex: number;
    validindexes: number[];
    latestproofroot: Record<string, unknown> | null;
    laststableproofroot: Record<string, unknown> | null;
}

/** Result from submitimports handler */
export interface ISubmitImportsResult {
    txid?: string;
    error?: boolean;
    message?: string;
}

/**
 * Operator switches that inhibit spending.
 *
 * These are brakes, not preferences: they exist so an operator can stop a
 * keeper submitting transactions without stopping it serving reads. The
 * legacy enforces them at ethInteractor.js:1508 (imports) and :1587
 * (notarizations).
 */
export interface ISpendPolicy {
    /** `--no-imports`: block submitimports only. */
    importsDisabled: boolean;
    /** `nowitnesssubmissions=true`: block every transaction submission. */
    submissionsDisabled: boolean;
}

/**
 * Base handler dependencies (injected into all handlers).
 *
 * Typed against the interfaces in ./ports, not against the five
 * implementation classes. Naming the classes made the seam untestable: a
 * double of the methods handlers call is not an EthereumProvider, so every
 * mock had to be cast with `as any` and nothing at the seam was checked. The
 * concrete classes satisfy these structurally — no `implements` needed — and
 * so does a mock.
 */
export interface IHandlerDependencies {
    /** Operator spend inhibitors; handlers must consult these before sending. */
    policy: ISpendPolicy;
    provider: IProviderPort;
    contracts: IContractsPort;
    txSender: ITxSenderPort;
    cache: ICachePort;
    config: IConfigPort;
}

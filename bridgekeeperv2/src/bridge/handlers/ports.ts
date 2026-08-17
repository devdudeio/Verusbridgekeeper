/**
 * What a handler needs from the infrastructure, stated as interfaces.
 *
 * IHandlerDependencies used to name the five implementation classes directly
 * (`import('../../ethereum/EthereumProvider').EthereumProvider` and so on).
 * None of them had an interface, so a test double could not be written that
 * satisfied the type — a mock of the six provider methods handlers actually
 * call is not an EthereumProvider — and every double in tests/bridge/handlers was
 * cast with `as any`. The result was that the one seam where the domain meets
 * its infrastructure was the only place the type system checked nothing: a
 * signature could change on either side and no test would notice, because the
 * mocks kept returning the old shape against an API that no longer existed.
 *
 * These interfaces are deliberately the used surface and nothing more. They
 * are structural, so the concrete classes satisfy them without declaring
 * `implements`, and a double satisfies them by having the same methods —
 * which is what makes the casts unnecessary.
 *
 * They are also the inventory G1e-015 asked for: the five-member bag is still
 * a bag, but what each member offers a handler is now written down.
 */

import type { ethers } from 'ethers';
import type { Ticker } from '../../types/common';
// A type-only module — no implementation is pulled in by depending on it.
import type { ITransactionResult } from '../../ethereum/types';
import type { IDelegatorContract } from '../../ethereum/delegator';

/**
 * A TTL'd key/value store as handlers see it.
 *
 * No clear(): handlers never wipe a store. BridgeService does, through
 * CacheManager.clearResponseCaches, which is not part of this seam.
 */
export interface ICacheStore {
    get<T>(key: string): T | null;
    set<T>(key: string, value: T, ttlMs?: number): void;
}

/** The four stores handlers read and write. */
export interface ICachePort {
    /** Cached RPC answers. Wiped when a new notarization arrives. */
    api: ICacheStore;
    /** Duplicate-submission guards. Never TTL'd, never wiped by an event. */
    submissions: ICacheStore;
    /** Block data, including proof roots. */
    block: ICacheStore;
    /** Import data. */
    import: ICacheStore;
}

/** Ethereum access, in the shape the handlers ask for it. */
export interface IProviderPort {
    getWallet(): ethers.Wallet;
    isOnline(timeoutMs?: number): Promise<boolean>;
    getBlock(tag?: string | number): Promise<ethers.Block | null>;
    getStorageProof(
        address: string,
        mappingKey: number,
        slot: number,
        blockHeight: number,
    ): Promise<Record<string, unknown>>;
    getBlockWithTransaction(
        height: number,
        pick: (count: number) => number,
    ): Promise<{ block: ethers.Block; transaction: ethers.TransactionResponse }>;
    hasPendingTransactionTo(address: string): Promise<boolean>;
}

/** The contracts a handler can reach. */
export interface IContractsPort {
    /** Signer-bound. Only for handlers that send. */
    getDelegator(): IDelegatorContract;
    /** Read-only. Everything else. */
    getDelegatorReadOnly(): IDelegatorContract;
}

/** Submitting a transaction. */
export interface ITxSenderPort {
    sendContractTransaction(
        contract: ethers.Contract,
        method: string,
        args: unknown[],
        overrides?: ethers.Overrides,
    ): Promise<ITransactionResult>;
}

/** The one config value handlers read. */
export interface IConfigPort {
    ticker: Ticker;
}

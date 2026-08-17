/**
 * The delegator contract's surface, as this keeper uses it.
 *
 * `ethers.Contract` reaches its methods through an index signature
 * (`[name: string]: BaseContractMethod`). That has two costs. The compiler
 * cannot tell `delegator.claimableFees` from `delegator.claimabelFees` — both
 * type-check, one fails at runtime with "not a function". And under
 * noUncheckedIndexedAccess every one of those reads becomes possibly
 * undefined, which would mean a guard at each of the twenty-odd call sites
 * for a condition that is really "is this method in the ABI".
 *
 * Declaring the methods answers both. A declared member takes precedence over
 * the index signature, so these reads are checked by name and are not
 * optional, while `contract[someString]` still goes through the index
 * signature for the one place that needs it — TransactionSender, which is
 * handed a method name at runtime.
 *
 * The interface extends ethers.Contract rather than replacing it, so a value
 * of this type is still an ethers.Contract everywhere one is expected, and
 * every declared member is a BaseContractMethod as that index signature
 * requires.
 *
 * Argument and return types are deliberately loose. They describe what the
 * call sites pass and receive; they are not a generated ABI binding, and
 * claiming more precision than has been checked against abi/VerusDelegator.json
 * would be the same mistake in a new place.
 */

import type { BaseContractMethod, Contract, ContractTransactionResponse } from 'ethers';

/**
 * What lastImportInfo returns. ethers decodes a Solidity struct into an
 * array-like Result with named members; only the four the keeper reads are
 * named here.
 */
export interface ILastImportInfo {
    height: bigint | number;
    hashOfTransfers: string;
    exporttxid: string;
    exporttxoutnum: bigint | number;
}

/**
 * A contract call resolving to `R`.
 *
 * Arguments stay untyped. ethers' index signature is
 * `BaseContractMethod<any[], any, any>`, and a declared property has to be
 * assignable to it, so pinning argument tuples here fights the base type for
 * a check that would only be as good as this hand-written mirror of the ABI.
 * The method *name* is what was unchecked before, and that is now checked.
 */
type Call<R = unknown> = BaseContractMethod<Array<unknown>, R, R>;

/**
 * A state-changing call. Invoking it broadcasts and resolves to a
 * transaction response; `.staticCall` still resolves to the decoded return,
 * which is how the send paths dry-run before broadcasting.
 */
type Write = BaseContractMethod<Array<unknown>, unknown, ContractTransactionResponse>;

/**
 * The delegator, with the methods this keeper calls.
 *
 * Anything not listed here still resolves through ethers' index signature, so
 * adding a call does not require touching this file — but a method listed
 * here is spelled once, in one place, and checked everywhere it is used.
 */
export interface IDelegatorContract extends Contract {
    // --- Reads -------------------------------------------------------------
    /** Accumulated notary fees claimable by a fee-pool VDXF key. */
    claimableFees: Call<bigint>;
    /**
     * Serialized currency definition.
     *
     * NOT PRESENT in abi/VerusDelegator.json, which carries 46 functions and
     * none by this name. ethers builds its methods from the ABI, so this call
     * fails with "getcurrency is not a function" whatever the deployed
     * contract offers. The legacy calls the same missing method
     * (ethInteractor.js:855) and its keeper on the testnet answers
     * getcurrency with {"result":{"error":true}}, which is consistent with a
     * bundled ABI that has fallen behind the deployment.
     *
     * Declared anyway so the name is in one place when the ABI is refreshed —
     * but declaring it does not make it work, and this is the one entry here
     * that the ABI does not back.
     */
    getcurrency: Call<string>;
    /** Serialized fork data for a notarization index. */
    bestForks: Call<string>;
    /**
     * Info about a previous import, keyed by txid. A struct, not a string:
     * the call sites read .height, .hashOfTransfers, .exporttxid and
     * .exporttxoutnum off it.
     */
    lastImportInfo: Call<ILastImportInfo>;
    /** The txid of the last import, on deployments that track it. */
    lastTxIdImport: Call<string>;
    /** The export start height at or before a given height. */
    exportHeights: Call<bigint>;
    /**
     * Exports ready to be imported into Verus, by height range.
     *
     * MUST be reached through `.staticCall`. The ABI marks this `nonpayable`
     * although it only reads, so ethers dispatches a plain call to
     * sendTransaction — which fails outright on a signer-less contract. The
     * declared return type describes what `.staticCall` yields.
     *
     * Returns unknown[]: the element shape lives in the bridge layer
     * (IContractExportSet) and naming it here would point the Ethereum layer
     * at the domain. The caller asserts it.
     */
    getReadyExportsByRange: Call<unknown[]>;
    /** Whether an import has already been processed. */
    checkImport: Call<boolean>;
    /** Current contract addresses behind the delegator. */
    contracts: Call<string>;
    /** Votes recorded for a proposed upgrade. */
    rollingUpgradeVotes: Call<unknown>;

    // --- Writes ------------------------------------------------------------
    /** Submit a notarization. The write this bridge exists for. */
    setLatestData: Write;
    /** Submit imports from Verus to Ethereum. */
    submitImports: Write;
    /** Claim accumulated notary fees. */
    claimfees: Write;
    /** Burn accumulated DAI fees. */
    burnFees: Write;
    /** Revoke a notary identity with its main address. */
    revokeWithMainAddress: Write;
    /** Revoke a notary identity with a multisig packet. */
    revokeWithMultiSig: Write;
    /** Recover a notary identity with its recovery address. */
    recoverWithRecoveryAddress: Write;
    /** Recover a notary identity with a multisig packet. */
    recoverWithMultiSig: Write;
    /** Vote for / submit a contract upgrade. */
    upgradeContracts: Write;
}

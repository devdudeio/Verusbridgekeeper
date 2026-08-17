/**
 * SubmitImportsHandler — processes and submits cross-chain imports to the contract.
 *
 * Workflow:
 * 1. Condition the import array (convert Verus addresses → ETH hex, reshape transfers).
 * 2. Call `checkImport(txid)` to see if already processed.
 * 3. Estimate gas and verify it's under the 5 M limit.
 * 4. Submit via `delegator.submitImports(importStruct)`.
 *
 * Gas limit: 5 M (SUBMIT_IMPORT_MAX_GAS).
 */

import { IRpcHandler } from '../../types/rpc';
import { ISubmitImportsResult, IHandlerDependencies } from './types';
import { fromBase58Check } from 'verus-typescript-primitives';
import { SUBMIT_IMPORT_MAX_GAS } from '../../config/constants';
import { verusFloatToSats } from '../../serialization/primitives';

/** Convert a Verus base58 address to 0x-prefixed ETH hex. */
function addressToHex(addr: string): string {
    if (!addr) return '0x0000000000000000000000000000000000000000';
    if (addr.startsWith('0x')) return addr;
    try {
        return '0x' + fromBase58Check(addr).hash.toString('hex');
    } catch {
        return addr;
    }
}

/**
 * The import structure as the daemon sends it, and as the contract wants it.
 *
 * conditionImport rewrites a payload in place: Verus i-addresses become
 * 20-byte hex, currencyvalues (a map) becomes currencyvalue (a struct), and
 * a destination grows destinationaddress/destinationtype next to its
 * address/type. So one type has to describe both ends — the daemon's fields
 * and the conditioned ones — which is why everything here is optional. That
 * is not vagueness: it is what "this object is halfway through a rewrite"
 * looks like written down.
 *
 * The field list is exactly what the code reads and writes. It was
 * Record<string, unknown> with an `as string` at each access, which type-checks
 * `t.destcurrencyid` and `t.destcurrencylD` identically.
 */
interface IImportDestination {
    /** Verus address in, hex out. */
    address?: string;
    type?: number;
    destinationaddress?: string;
    destinationtype?: number;
}

interface IImportTransfer {
    /** Daemon form: { [currencyid]: amount }. Removed by conditioning. */
    currencyvalues?: Record<string, string | number | bigint>;
    /** Contract form, written by conditioning. */
    currencyvalue?: { currency: string; amount: bigint };
    feecurrencyid?: string;
    destcurrencyid?: string;
    destsystemid?: string;
    secondreserveid?: string;
    exportto?: string;
    /** Verus float in, satoshis out. */
    fees?: string | bigint;
    destination?: IImportDestination;
    flags?: number;
}

interface IImportObject {
    sourcesystemid?: string;
    importcurrencyid?: string;
    destinationsystemid?: string;
    destinationcurrencyid?: string;
    transfers?: IImportTransfer[];
    txid?: string;
}

/**
 * Condition a submit-imports array: convert Verus addresses to ETH hex wherever
 * the contract expects them (currencyvalues, feecurrencyid, destcurrencyid,
 * destsystemid, secondreserveid, etc.).
 *
 * This mirrors the old `conditionSubmitImports` + `reshapeTransfers` + `fixETHObjects`.
 */
function conditionImport(importObj: IImportObject): IImportObject {
    const result = { ...importObj };

    // Convert top-level address fields
    if (result.sourcesystemid !== undefined) {
        result.sourcesystemid = addressToHex(result.sourcesystemid);
    }
    if (result.importcurrencyid !== undefined) {
        result.importcurrencyid = addressToHex(result.importcurrencyid);
    }
    if (result.destinationsystemid !== undefined) {
        result.destinationsystemid = addressToHex(result.destinationsystemid);
    }
    if (result.destinationcurrencyid !== undefined) {
        result.destinationcurrencyid = addressToHex(result.destinationcurrencyid);
    }

    // Condition transfers
    if (result.transfers) {
        result.transfers = result.transfers.map(conditionTransfer);
    }

    return result;
}

/** Condition a single transfer object for contract submission. */
function conditionTransfer(transfer: IImportTransfer): IImportTransfer {
    const t = { ...transfer };

    // Convert currencyvalues → currencyvalue (single key/value for the contract struct)
    if (t.currencyvalues && !t.currencyvalue) {
        const cv = t.currencyvalues;
        const [firstKey] = Object.keys(cv);
        if (firstKey !== undefined) {
            const value = cv[firstKey];
            const currency = addressToHex(firstKey);
            const amount =
                typeof value === 'string'
                    ? verusFloatToSats(value)
                    : BigInt(value as number | bigint);
            t.currencyvalue = { currency, amount };
        }
        delete t.currencyvalues;
    }

    // Convert address fields.
    //
    // These test for presence, not for `typeof x === 'string'` as they did
    // before the fields had types. A non-string address — null, a number —
    // used to pass through untouched and reach the ABI encoder; it now throws
    // out of addressToHex or off .startsWith below, which handle() turns into
    // an RPC error. Both reject the transfer; this one says which field.
    if (t.feecurrencyid !== undefined) t.feecurrencyid = addressToHex(t.feecurrencyid);
    if (t.destcurrencyid !== undefined) t.destcurrencyid = addressToHex(t.destcurrencyid);
    if (t.destsystemid !== undefined) t.destsystemid = addressToHex(t.destsystemid);
    if (t.secondreserveid !== undefined) t.secondreserveid = addressToHex(t.secondreserveid);
    if (t.exportto !== undefined) t.exportto = addressToHex(t.exportto);

    // Fees to bigint
    if (typeof t.fees === 'string') t.fees = verusFloatToSats(t.fees);

    // Condition destination.
    //
    // Where the previous code assigned `dest.address` unconditionally, an
    // absent address wrote the key holding undefined; it is now left absent.
    // Both mean "no usable destination address" and both fail the same way in
    // the ABI encoder, but absent is the honest shape.
    if (t.destination) {
        const dest = t.destination;
        if (dest.address !== undefined) {
            if (dest.address.startsWith('0x')) {
                dest.destinationaddress = dest.address;
            } else {
                try {
                    dest.destinationaddress =
                        '0x' + fromBase58Check(dest.address).hash.toString('hex');
                } catch {
                    dest.destinationaddress = dest.address;
                }
            }
        }
        // Omitted rather than written as undefined when neither is set —
        // the same shape change as destinationaddress above.
        const destinationtype = dest.type ?? dest.destinationtype;
        if (destinationtype !== undefined) {
            dest.destinationtype = destinationtype;
        }
        t.destination = dest;
    }

    return t;
}

/** Convert a Verus-float "X.XXXXXXXX" to satoshi bigint. */
export class SubmitImportsHandler implements IRpcHandler<unknown[], ISubmitImportsResult> {
    readonly method = 'submitimports';
    private deps: IHandlerDependencies;

    constructor(deps: IHandlerDependencies) {
        this.deps = deps;
    }

    /**
     * Handle `submitimports` RPC.
     * @param params - `[importObject]` — a Verus import structure
     * @returns `{ txid }` on success
     */
    async handle(params?: unknown[]): Promise<ISubmitImportsResult> {
        if (!params || params.length < 1) {
            throw new Error('submitimports requires [importObject]');
        }

        // Operator brakes, checked before anything is signed. The legacy
        // blocks this path on `noaccount || noimports || spendDisabled`
        // (ethInteractor.js:1508).
        if (this.deps.policy.submissionsDisabled) {
            return { error: true, message: 'Submissions disabled (nowitnesssubmissions)' };
        }
        if (this.deps.policy.importsDisabled) {
            return { error: true, message: 'Import submission disabled (--no-imports)' };
        }

        // Check wallet
        try {
            this.deps.provider.getWallet();
        } catch {
            return { error: true, message: 'No wallet configured — cannot submit imports' };
        }

        try {
            // The daemon's payload is untyped when it arrives; this is the
            // boundary where it is claimed to be an import structure.
            const importObj = conditionImport(params[0] as IImportObject);
            const delegator = this.deps.contracts.getDelegator();

            // Check if already processed
            if (importObj.txid) {
                const processed = await delegator.checkImport(importObj.txid);
                if (processed) {
                    // Already processed — return last known hash
                    const lastHash =
                        this.deps.cache.submissions.get<string>('lastSubmitImportHash');
                    // Omit txid rather than sending it as null when the
                    // guard has no hash recorded.
                    return lastHash ? { txid: lastHash } : {};
                }
            }

            // Skip if one of ours is already in the mempool
            // (ethInteractor.js:1641).
            const delegatorAddress = await delegator.getAddress();
            if (await this.deps.provider.hasPendingTransactionTo(delegatorAddress)) {
                return { error: true, message: 'An import is already pending' };
            }

            // Static call to test for revert
            await delegator.submitImports.staticCall(importObj);

            // Estimate gas
            const gasEstimate = await delegator.submitImports.estimateGas(importObj);
            if (gasEstimate > BigInt(SUBMIT_IMPORT_MAX_GAS)) {
                return {
                    error: true,
                    message: `Gas limit exceeded: ${gasEstimate} > ${SUBMIT_IMPORT_MAX_GAS}`,
                };
            }

            // Submit the transaction
            const result = await this.deps.txSender.sendContractTransaction(
                delegator,
                'submitImports',
                [importObj],
                { gasLimit: BigInt(SUBMIT_IMPORT_MAX_GAS) },
            );

            this.deps.cache.submissions.set('lastSubmitImportHash', result.hash);
            return { txid: result.hash };
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            return { error: true, message: `submitImports: ${msg}` };
        }
    }
}

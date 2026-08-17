/**
 * GetBestProofRootHandler — validates Verus-supplied proof roots against Ethereum blocks.
 *
 * For each input proof root, fetches the corresponding block and transaction to
 * compute the expected stateroot, blockhash, power, and gas price, then compares
 * with the input. Returns the best valid index, the list of all valid indices,
 * and a fresh "latest" proof root built from block `latestBlock - 30`.
 *
 * Gas price calculation follows fork-height-dependent reduction logic:
 * - Before fork1: min 10 VRSC  (1000000000 sats)
 * - fork1..fork2-1: min 5 VRSC (500000000 sats)
 * - fork2..fork3-1: adjusted * 1.2, min 1 VRSC (100000000 sats)
 * - fork3+: adjusted * 1.2, min 1 VRSC
 *
 * Results are throttled with a 20 s cooldown on the block-number cache.
 */

import { IRpcHandler } from '../../types/rpc';
import { IGetBestProofRootResult, IHandlerDependencies } from './types';
import { removeHexPrefix } from '../../utils/hex';
import { requireParams, asObject, asArray } from '../../utils/params';

import {
    ETH_NOTARIZATION_DEFAULT_VERSION,
    ETH_NOTARIZATION_DEFAULT_TYPE,
    CHAIN_CONFIG,
    TESTNET_ETH_CONTRACT_START_HEIGHT,
    ETH_CONTRACT_START_HEIGHT,
    TESTNET_ETH_GAS_REDUCTION_HEIGHT,
    ETH_GAS_REDUCTION_HEIGHT,
    TESTNET_ETH_GAS_REDUCTION_HEIGHT2,
    ETH_GAS_REDUCTION_HEIGHT2,
    TESTNET_ETH_GAS_REDUCTION_HEIGHT3,
    ETH_GAS_REDUCTION_HEIGHT3,
} from '../../config/constants';
import { uint64ToVerusFloat, verusFloatToSats } from '../../serialization/primitives';

/**
 * Upper bound on caller-supplied proof roots. Each costs an Ethereum round
 * trip to validate, and the validation loop keeps running after the request
 * has timed out.
 */
const MAX_PROOFROOTS = 100;

/** Reverse bytes of a hex string (pair-wise) */
function reverseBytes(hex: string): string {
    const m = hex.match(/.{2}/g);
    return m ? m.reverse().join('') : hex;
}

/** Input proof root from the Verus daemon */
interface IInputProofRoot {
    version: number;
    type: number;
    systemid: string;
    height: number;
    stateroot: string;
    blockhash: string;
    power: string;
    gasprice: string | number;
}

export class GetBestProofRootHandler implements IRpcHandler<unknown[], IGetBestProofRootResult> {
    readonly method = 'getbestproofroot';
    private deps: IHandlerDependencies;

    constructor(deps: IHandlerDependencies) {
        this.deps = deps;
    }

    /**
     * Handle `getbestproofroot` RPC.
     * @param params - `[{ proofroots: IInputProofRoot[] }]`
     */
    async handle(params?: unknown[]): Promise<IGetBestProofRootResult> {
        const p = requireParams(params, 1, 'getbestproofroot [{ proofroots }]');
        const input = asObject(p[0], 'input');

        // Bounded: each entry costs an Ethereum round trip to validate, and
        // the loop is not cancelled when the request times out. An unbounded
        // caller-supplied array was a way to keep the provider busy long
        // after anyone was waiting for the answer.
        const proofroots = (
            input.proofroots === undefined
                ? []
                : asArray(input.proofroots, 'proofroots', MAX_PROOFROOTS)
        ) as IInputProofRoot[];
        const ticker = this.deps.config.ticker;

        // Get latest block number (cached with 20 s throttle)
        let latestBlock = this.deps.cache.api.get<number>('lastBestProofBlock');
        if (latestBlock == null) {
            const block = await this.deps.provider.getBlock('latest');
            if (!block) {
                // No block yet — normally only during the first seconds after
                // startup. The legacy answers `{result:{error:true}}` here
                // (ethInteractor.js:1015). Returning bestindex -1 instead
                // would be indistinguishable from a genuine "no candidate was
                // valid", and latestproofroot: null is a value the legacy
                // never emits.
                throw new Error('No latest block available yet');
            }
            latestBlock = block.number;
            this.deps.cache.api.set('lastBestProofBlock', latestBlock, 20_000);
        }

        const contractStartHeight = ticker === 'VRSCTEST'
            ? TESTNET_ETH_CONTRACT_START_HEIGHT
            : ETH_CONTRACT_START_HEIGHT;

        let bestindex = -1;
        const validindexes: number[] = [];

        for (let i = 0; i < proofroots.length; i++) {
            const pr = proofroots[i];
            if (!pr || pr.height < contractStartHeight) continue;

            const valid = await this.checkProofRoot(pr, ticker);
            if (valid) {
                validindexes.push(i);
                // bestindex starts at 0 rather than i, matching the legacy
                // (ethInteractor.js:1045-1049) — see the note there.
                if (bestindex === -1) bestindex = 0;
                const best = proofroots[bestindex];
                if (best && best.height < pr.height) {
                    bestindex = i;
                }
            }
        }

        // Build latest proof root at stable height (latestBlock - 30)
        const stableHeight = latestBlock - 30;
        let latestproofroot: Record<string, unknown>;

        const bestRoot = bestindex === -1 ? undefined : proofroots[bestindex];
        if (bestRoot && bestRoot.height >= stableHeight) {
            latestproofroot = bestRoot as unknown as Record<string, unknown>;
        } else {
            latestproofroot = await this.getProofRoot(stableHeight, ticker);
        }

        const laststableproofroot = await this.getProofRoot(stableHeight, ticker);

        return { bestindex, validindexes, latestproofroot, laststableproofroot };
    }

    /** Build a proof root for a specific block height */
    private async getProofRoot(
        height: number,
        ticker: string,
    ): Promise<Record<string, unknown>> {
        // Check block cache
        const cacheKey = `proofroot-${height}`;
        const cached = this.deps.cache.block.get<Record<string, unknown>>(cacheKey);
        if (cached) return cached;

        // Median transaction of the block supplies the gas price.
        //
        // ceil(n/2) is not the median index — for a two-transaction block it
        // is the last one — but it is what both keepers compute, so it stays.
        //
        // Deliberate divergence (G1a-021) for the single-transaction case.
        // The legacy special-cases it to index 1 (ethInteractor.js:1096),
        // which is out of range for a one-element array, so it fetches
        // `undefined` and throws out of getProofRoot; its own checkProofRoot
        // uses the unguarded ceil(1/2) == 1 and fails the same way. Index 0
        // is the only transaction there is, and returning a real gas price
        // beats erroring. Effectively unreachable on mainnet, plausible on
        // Sepolia.
        const { block, transaction: tx } = await this.deps.provider.getBlockWithTransaction(
            height,
            (count) => (count === 1 ? 0 : Math.ceil(count / 2)),
        );
        if (!tx) throw new Error(`Transaction not found at block ${height}`);

        const gasPriceInSats = (tx.gasPrice ?? 0n) / 10n;
        const ethSystemId = CHAIN_CONFIG.VETH_CURRENCY_ID[ticker as 'VRSCTEST' | 'VRSC'];

        const result: Record<string, unknown> = {
            version: ETH_NOTARIZATION_DEFAULT_VERSION,
            type: ETH_NOTARIZATION_DEFAULT_TYPE,
            systemid: ethSystemId,
            height,
            stateroot: reverseBytes(removeHexPrefix(block.stateRoot ?? '')),
            blockhash: reverseBytes(removeHexPrefix(block.hash ?? '')),
            // The legacy reads a different field: BigInt(block?.totalDifficulty
            // || '0') at ethInteractor.js:1131. ethers v6 does not expose
            // totalDifficulty on Block at all, so matching it literally would
            // mean a raw eth_getBlockByNumber for one value.
            //
            // It reports the same thing here. Post-merge `difficulty` is 0,
            // and the network agrees the Ethereum power is zero: every type-2
            // proof root in the confirmed notarizations on VRSCTEST carries
            //
            //   "power": "0000…0000" (64 zeros), "gasprice": 5.00000000
            //
            // read from the daemon with `verus -chain=VRSCTEST
            // getnotarizationdata vETH`. The type-1 (Verus) roots in the same
            // notarizations carry real nonzero powers, so the zero is the
            // Ethereum value and not an empty response. The legacy's `|| '0'`
            // reaches the same result whether the node omits totalDifficulty
            // or returns it as zero.
            //
            // Both keepers also accept a zero power outright in checkProofRoot
            // below, so nothing downstream depends on the distinction.
            power: (block.difficulty ?? 0n).toString(16),
            gasprice: this.computeGasPriceString(height, gasPriceInSats, ticker),
        };

        this.deps.cache.block.set(cacheKey, result, 300_000);
        return result;
    }

    /** Validate a proof root against actual block data */
    private async checkProofRoot(
        pr: IInputProofRoot,
        ticker: string,
    ): Promise<boolean> {
        const ethSystemId = CHAIN_CONFIG.VETH_CURRENCY_ID[ticker as 'VRSCTEST' | 'VRSC'];

        // Basic field validation
        if (
            pr.version !== ETH_NOTARIZATION_DEFAULT_VERSION ||
            pr.type !== ETH_NOTARIZATION_DEFAULT_TYPE ||
            pr.systemid !== ethSystemId
        ) {
            return false;
        }

        const forkHeight1 = ticker === 'VRSCTEST' ? TESTNET_ETH_GAS_REDUCTION_HEIGHT : ETH_GAS_REDUCTION_HEIGHT;
        const forkHeight3 = ticker === 'VRSCTEST' ? TESTNET_ETH_GAS_REDUCTION_HEIGHT3 : ETH_GAS_REDUCTION_HEIGHT3;

        // Only two conditions, not three. See the gas-price check below.
        const check1 = pr.height < forkHeight1;
        const check3 = !check1 && pr.height >= forkHeight3;

        // Fetch block data (cached).
        //
        // A failure here is NOT a verdict on the proof root. Returning false
        // told the daemon "this candidate is invalid" when the truth was
        // "the Ethereum node did not answer" — so a provider hiccup could
        // make every candidate look invalid and the daemon act on it. The
        // legacy throws (ethInteractor.js:1186); the error propagates out of
        // the handler and the server renders it as an error response.
        let localRoot: Record<string, unknown>;
        try {
            localRoot = await this.getProofRoot(pr.height, ticker);
        } catch (err) {
            throw new Error(
                `checkProofRoot: could not read block ${pr.height}: ` +
                    `${err instanceof Error ? err.message : String(err)}`,
            );
        }

        // Check stateroot and blockhash match
        if (localRoot.stateroot !== pr.stateroot || localRoot.blockhash !== pr.blockhash) {
            return false;
        }

        // Gas price check depends on fork height
        const gasToCheck = verusFloatToSats(pr.gasprice);

        let checkPassed: boolean;
        if (check1) {
            checkPassed = true;
        } else if (check3) {
            checkPassed = uint64ToVerusFloat(gasToCheck) === (localRoot.gasprice as string);
        } else {
            // Everything between fork 1 and fork 3 is accepted without a gas
            // check — matching the production keeper (G1a-010).
            //
            // The legacy carries a third rule for [forkHeight2, forkHeight3)
            // that never runs. Its flags are assigned as
            //
            //     let check3 = false, check2 = false;
            //     let check1 = height < FH1;
            //     if (!check1) { check3 = height >= FH3 }
            //     else if (!check3) { check2 = height >= FH2 }
            //
            // (ethInteractor.js:1162-1172). The check2 assignment is in the
            // `else` of `if (!check1)`, so it is evaluated only when check1
            // is true — when height < FH1 <= FH2 — and check2 is therefore
            // always false. The rewrite had rewritten these as three
            // independent expressions, which made check2 live and enforced a
            // gas-price equality rule no keeper on the network enforces. A
            // proof root every other notary accepts would have been rejected
            // here.
            //
            // Restoring the legacy's reachability is the parity-correct move,
            // and it collapses that branch into this one. The legacy's own
            // comment above checkProofRoot calls the chain "a mess because it
            // compensates for multiple past errors" — this is one of them,
            // and it is consensus, so it is preserved rather than fixed.
            checkPassed = true;
        }

        if (!checkPassed) return false;

        // Power check: known-good values or zero.
        //
        // Deliberate divergence (G1a-022). `power` is an unprefixed hex
        // string, produced by .toString(16). The legacy compares
        // `BigInt(power) == BigInt(0)`, and BigInt() on an unprefixed string
        // parses *decimal* — so any power containing a-f that is not one of
        // the two literals below makes the legacy throw a SyntaxError, which
        // propagates out as {error:true}. Reading it as hex is the correct
        // reading and is kept. The two sides agree on '0', on 64 zeros, and
        // on both accept-listed values; they differ only in the failure mode
        // for other input (legacy: throw, here: a negative verdict).
        const knownPowers = [
            '000000000000000000000000000000000000000000000000003c656d23029ab0', // testnet sepolia
            '000000000000000000000000000000000000000000000c70d815d562d3cfa955', // mainnet
        ];
        if (
            knownPowers.includes(pr.power) ||
            BigInt('0x' + (pr.power || '0')) === 0n
        ) {
            return true;
        }

        return false;
    }

    /**
     * Compute the gas price string with fork-height-dependent reduction.
     * Matches the original ethInteractor.js `getProofRoot` logic exactly.
     */
    private computeGasPriceString(height: number, gasPriceInSats: bigint, ticker: string): string {
        const fh1 = ticker === 'VRSCTEST' ? TESTNET_ETH_GAS_REDUCTION_HEIGHT : ETH_GAS_REDUCTION_HEIGHT;
        const fh2 = ticker === 'VRSCTEST' ? TESTNET_ETH_GAS_REDUCTION_HEIGHT2 : ETH_GAS_REDUCTION_HEIGHT2;
        const fh3 = ticker === 'VRSCTEST' ? TESTNET_ETH_GAS_REDUCTION_HEIGHT3 : ETH_GAS_REDUCTION_HEIGHT3;

        if (height < fh1) {
            return gasPriceInSats < 1000000000n ? '10.00000000' : uint64ToVerusFloat(gasPriceInSats);
        } else if (height >= fh3) {
            const adjusted = gasPriceInSats * 12n / 10n;
            return adjusted < 100000000n ? '1.00000000' : uint64ToVerusFloat(adjusted);
        } else if (height >= fh2) {
            const adjusted = gasPriceInSats * 12n / 10n;
            return adjusted < 100000000n ? '1.00000000' : uint64ToVerusFloat(adjusted);
        } else {
            return gasPriceInSats < 500000000n ? '5.00000000' : uint64ToVerusFloat(gasPriceInSats);
        }
    }
}

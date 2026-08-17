/**
 * GetExportsHandler — returns pending cross-chain exports.
 *
 * Queries the delegator contract for ready exports in a height range,
 * builds ETH storage proofs and serialized components for each export set,
 * and returns the data in a format the Verus daemon can consume.
 */

import { ethers } from 'ethers';
import { IRpcHandler } from '../../server/types';
import {
    IGetExportsResult,
    IHandlerDependencies,
    ICrossChainExportInfo,
    IOutboundTransfer,
    IOutboundDestination,
    IContractExportSet,
    IContractTransfer,
} from './types';
import {
    FLAG_IMPORT_TO_SOURCE,
    TRANSFER_TYPE_ETH,
    getChainConfig,
} from '../../config/constants';
import { removeHexPrefix, reverseHex, padHex } from '../../utils/hex';
import { requireParams, asString, asHeight } from '../../utils/params';
import {
    createCrossChainExport,
    createComponents,
    createOutboundTransfers,
} from '../../serialization/CrossChainExportCodec';
import { serializeEthFullProof } from '../../serialization/EthProofSerializer';
import {
    writeVarInt,
    writeCompactSize,
    uint64ToVerusFloat,
    SATS_PER_COIN,
} from '../../serialization/primitives';
import {
    toBase58Check,
    fromBase58Check,
} from 'verus-typescript-primitives';
import {
    I_ADDR_VERSION,
    R_ADDR_VERSION,
} from 'verus-typescript-primitives/dist/constants/vdxf';

/** Transfer flag: cross-system transfer */
const CROSS_SYSTEM = 0x40;
/** Transfer flag: reserve-to-reserve conversion */
const RESERVE_TO_RESERVE = 0x400;
/** Destination type: R-address (PKH, version byte 2) */
const R_ADDRESS_TYPE = 2;
/** Destination type: I-address (ID, version byte 4) */
const I_ADDRESS_TYPE = 4;
/** Destination type: ETH address (version byte 9) */
const ETH_ADDRESS_TYPE = 9;
/** Destination type mask (lower 7 bits) */
const ADDRESS_TYPE_MASK = 0x7f;
/** Destination flag: has auxiliary destinations */
const FLAG_DEST_AUX = 64;
/** uint160 (20 bytes) address length */
const UINT160_LENGTH = 20;
/** Destination type: register currency */
const DEST_REGISTERCURRENCY = 6;
/** Solidity slot of the delegator's readyExports mapping. */
const READY_EXPORTS_SLOT = 0;

export class GetExportsHandler implements IRpcHandler<unknown[], IGetExportsResult[]> {
    readonly method = 'getexports';
    private deps: IHandlerDependencies;

    constructor(deps: IHandlerDependencies) {
        this.deps = deps;
    }

    async handle(params?: unknown[]): Promise<IGetExportsResult[]> {
        const p = requireParams(params, 3, 'getexports [chainname, heightstart, heightend]');

        // Parsed, not asserted. A height arriving as the string "1" defeated
        // `heightstart === 1`, and "256".toString(16) is "256" — which asks
        // eth_getProof for a different block than the caller meant.
        const chainname = asString(p[0], 'chainname');
        let heightstart = asHeight(p[1], 'heightstart');
        const heightend = asHeight(p[2], 'heightend');

        if (heightend < heightstart) {
            throw new Error(
                `heightend (${heightend}) must not be below heightstart (${heightstart})`,
            );
        }

        const ticker = this.deps.config.ticker;
        const chainConfig = getChainConfig(ticker);

        // Validate chain name matches expected Verus system ID
        if (chainname !== chainConfig.verusSystemId) {
            throw new Error(`i-Address not ${ticker}`);
        }

        // Check provider connectivity
        const isOnline = await this.deps.provider.isOnline();
        if (!isOnline) {
            throw new Error('web3 provider is not connected');
        }

        // Check cache
        const cacheKey = JSON.stringify(params);
        const cached = this.deps.cache.api.get<IGetExportsResult[]>(cacheKey);
        if (cached) {
            return cached;
        }

        // Normalize height: if 1, start from 0
        heightstart = heightstart === 1 ? 0 : heightstart;

        const delegator = this.deps.contracts.getDelegatorReadOnly();
        const output: IGetExportsResult[] = [];

        // Get the previous start height for the given height
        const previousStartHeight: bigint = await delegator.exportHeights(heightstart);

        // Get all ready export sets in the range
        const exportSets: IContractExportSet[] = await delegator.getReadyExportsByRange(
            previousStartHeight,
            heightend,
        );

        for (const exportSet of exportSets) {
            const transfers = exportSet.transfers as unknown as IContractTransfer[];

            // Determine if bridge converter is active based on first transfer
            const firstTransferFlags = Number(transfers[0].flags);
            const importCurrency =
                (firstTransferFlags & FLAG_IMPORT_TO_SOURCE) > 0
                    ? transfers[0].currencyvalue.currency
                    : transfers[0].destcurrencyid;

            const bridgeConverterActive =
                importCurrency.toLowerCase() === chainConfig.bridgeCurrencyHex.toLowerCase();

            const startHeight = Number(exportSet.startHeight);
            const endHeight = Number(exportSet.endHeight);

            // Build export info (JSON-ready format)
            const exportinfo = createCrossChainExport(
                transfers,
                startHeight,
                endHeight,
                bridgeConverterActive,
                chainConfig,
            );

            // Build txid from export hash (reversed bytes, no 0x prefix)
            const txid = reverseHex(removeHexPrefix(exportSet.exportHash));

            // Get ETH storage proof
            const proof = await this.getStorageProof(
                delegator,
                startHeight,
                heightend,
            );

            // Serialize the ETH proof
            const serializedProof = serializeEthFullProof(proof);

            // Build the VDXF component (serialized CCE + prevExportHash)
            const components = createComponents(
                transfers,
                startHeight,
                endHeight,
                exportSet.prevExportHash,
                bridgeConverterActive,
                chainConfig,
            );

            const partialtransactionproof = serializedProof.toString('hex') + components;

            // Convert transfers to Verus outbound format
            const outboundTransfers = createOutboundTransfers(transfers);

            output.push({
                height: endHeight,
                txid,
                txoutnum: 0,
                exportinfo,
                partialtransactionproof,
                transfers: outboundTransfers,
            });
        }

        // Cache the result
        this.deps.cache.api.set(cacheKey, output);

        return output;
    }

    // ── Cross-chain export builder ──────────────────────────────────────

    // ── ETH Storage Proof ───────────────────────────────────────────────

    /**
     * Get an ETH storage proof for the export at the given index.
     *
     * The readyExports mapping is declared at slot 0; the key derivation and
     * the eth_getProof call belong to the Ethereum layer.
     */
    private async getStorageProof(
        delegator: ethers.Contract,
        exportIndex: number,
        blockHeight: number,
    ): Promise<Record<string, unknown>> {
        const delegatorAddress = await delegator.getAddress();
        return this.deps.provider.getStorageProof(
            delegatorAddress,
            exportIndex,
            READY_EXPORTS_SLOT,
            blockHeight,
        );
    }

    // ── ETH Proof Serialization ─────────────────────────────────────────

    // ── Component Builder ───────────────────────────────────────────────

    // ── Raw CCE for component serialization ─────────────────────────────

    // ── CCE Binary Serialization ────────────────────────────────────────

    // ── Reserve Transfer Serialization ──────────────────────────────────

    // ── Outbound Transfer Formatting ────────────────────────────────────

    // ── Address Conversion Utilities ────────────────────────────────────

    // ── Amount Conversion ───────────────────────────────────────────────

    // ── Currency Value Map Serialization ────────────────────────────────

    // ── Binary Encoding Utilities ───────────────────────────────────────

}

// ── Serialization functions ────────────────────────────────────────────
// Extracted from the class verbatim so they can be pinned by golden vectors.
// No logic changed: bodies are byte-identical, only indentation and the
// method header differ.





// ── Internal Types ──────────────────────────────────────────────────────


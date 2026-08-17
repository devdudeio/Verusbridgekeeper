/**
 * CrossChainExportCodec — the cross-chain export as the Verus daemon and the
 * delegator contract expect it.
 *
 * Lifted verbatim from GetExportsHandler. An unused module of this name
 * previously encoded a different format — fields in another order, uint32
 * heights where this writes varints, a reversed hashtransfers, a
 * rewardaddress where this writes an exporter placeholder. That twin is
 * deleted; this is the code that has been on the wire.
 */

import { ethers } from 'ethers';
import {
    ICrossChainExportInfo,
    IOutboundTransfer,
    IOutboundDestination,
    IContractTransfer,
} from '../bridge/handlers/types';
import { getChainConfig } from '../config/constants';
import { removeHexPrefix, reverseHex } from '../utils/hex';
import { writeVarInt, writeCompactSize, uint64ToVerusFloat, SATS_PER_COIN } from './primitives';
import { toBase58Check, fromBase58Check } from 'verus-typescript-primitives';
import {
    I_ADDRESS_VERSION as I_ADDR_VERSION,
    R_ADDRESS_VERSION as R_ADDR_VERSION,
} from '../config/vdxf-constants';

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

/** Raw CCE structure for binary serialization (amounts as numbers, not float strings) */
export interface IRawCrossChainExport {
    version: number;
    flags: number;
    sourcesystemid: string;
    hashtransfers: string;
    destinationsystemid: string;
    destinationcurrencyid: string;
    sourceheightstart: number;
    sourceheightend: number;
    numinputs: number;
    totalamounts: Array<{ currency: string; amount: number }>;
    totalfees: Array<{ currency: string; amount: number }>;
    totalburned: Array<{ currency: string; amount: number }>;
    firstinput: number;
}
/**
 * Build a cross-chain export info object from raw contract transfers.
 * Equivalent to the old `createCrossChainExport` with jsonready=true.
 */
export function createCrossChainExport(
    transfers: IContractTransfer[],
    startHeight: number,
    endHeight: number,
    bridgeConverterActive: boolean,
    chainConfig: ReturnType<typeof getChainConfig>,
): ICrossChainExportInfo {
    // Hash all serialized transfers
    const serializedTransfers = serializeReserveTransfers(transfers);
    const hashtransfers = ethers.keccak256(serializedTransfers);

    // Sum up total amounts and fees by currency
    const totalAmountsMap = new Map<string, bigint>();
    const totalFeesMap = new Map<string, bigint>();

    for (const transfer of transfers) {
        const currencyAddr = ethAddressToVAddress(
            transfer.currencyvalue.currency,
            I_ADDR_VERSION,
        );
        const feeAddr = ethAddressToVAddress(
            transfer.feecurrencyid,
            I_ADDR_VERSION,
        );
        const amount = BigInt(transfer.currencyvalue.amount);
        const fees = BigInt(transfer.fees);

        // Add currency amount + fees to totalAmounts
        totalAmountsMap.set(
            currencyAddr,
            (totalAmountsMap.get(currencyAddr) ?? 0n) + amount,
        );
        totalAmountsMap.set(
            feeAddr,
            (totalAmountsMap.get(feeAddr) ?? 0n) + fees,
        );

        // Add fees to totalFees
        totalFeesMap.set(
            feeAddr,
            (totalFeesMap.get(feeAddr) ?? 0n) + fees,
        );
    }

    const totalamounts = Array.from(totalAmountsMap.entries()).map(([currency, amount]) => ({
        currency,
        amount: uint64ToVerusFloat(amount),
    }));

    const totalfees = Array.from(totalFeesMap.entries()).map(([currency, amount]) => ({
        currency,
        amount: uint64ToVerusFloat(amount),
    }));

    // Determine the destination currency based on bridge state
    const ethSystemId = ethAddressToVAddress(
        chainConfig.vethIdHex,
        I_ADDR_VERSION,
    );

    return {
        version: 1,
        flags: 2,
        sourcesystemid: ethSystemId,
        hashtransfers: removeHexPrefix(hashtransfers),
        destinationsystemid: chainConfig.verusSystemId,
        destinationcurrencyid: bridgeConverterActive
            ? chainConfig.bridgeId
            : chainConfig.verusSystemId,
        sourceheightstart: startHeight,
        sourceheightend: endHeight,
        numinputs: transfers.length,
        totalamounts,
        totalfees,
        totalburned: [{ currency: '0x0000000000000000000000000000000000000000', amount: 0 }],
        rewardaddress: '',
        firstinput: 1,
    };
}

/**
 * Build the VDXF component that gets appended to the proof.
 * Contains the serialized CCrossChainExport + previousExportHash wrapped
 * in a VDXF envelope (key + version + compact-size-prefixed payload).
 */
export function createComponents(
    transfers: IContractTransfer[],
    startHeight: number,
    endHeight: number,
    previousExportHash: string,
    bridgeConverterActive: boolean,
    chainConfig: ReturnType<typeof getChainConfig>,
): string {
    // Build the CCE in raw (non-JSON) mode for serialization
    const cce = buildRawCrossChainExport(
        transfers,
        startHeight,
        endHeight,
        bridgeConverterActive,
        chainConfig,
    );
    const serializedCce = serializeCrossChainExport(cce);
    const prevHash = Buffer.from(removeHexPrefix(previousExportHash), 'hex');

    // Concatenate CCE + prevHash
    const payload = Buffer.concat([serializedCce, prevHash]);

    // Wrap in VDXF envelope: key(20) + version(1) + compactSize(len) + payload
    const exportKey = Buffer.from(chainConfig.vdxfDataKey, 'hex');
    const versionBuf = Buffer.alloc(1);
    versionBuf.writeUInt8(1);

    let vdxfWrapped = Buffer.concat([
        exportKey,
        versionBuf,
        writeCompactSize(payload.length),
        payload,
    ]);

    // Wrap with outer compactSize
    vdxfWrapped = Buffer.concat([writeCompactSize(vdxfWrapped.length), vdxfWrapped]);

    // Build the component frame
    const parts: Buffer[] = [];

    // compactSize(1) — one component
    parts.push(writeCompactSize(1));

    // elType = 7 (uint16 LE)
    const elType = Buffer.alloc(2);
    elType.writeUInt16LE(7);
    parts.push(elType);

    // elIdx = 0 (uint16 LE)
    const elIdx = Buffer.alloc(2);
    elIdx.writeUInt16LE(0);
    parts.push(elIdx);

    // elVchObj = vdxfWrapped
    parts.push(vdxfWrapped);

    // elProof = empty (4 zero bytes)
    parts.push(Buffer.from('00000000', 'hex'));

    return Buffer.concat(parts).toString('hex');
}

/**
 * Build a raw (non-JSON) cross-chain export for binary serialization.
 * Amounts stay as raw integers (not Verus float strings).
 */
export function buildRawCrossChainExport(
    transfers: IContractTransfer[],
    startHeight: number,
    endHeight: number,
    bridgeConverterActive: boolean,
    chainConfig: ReturnType<typeof getChainConfig>,
): IRawCrossChainExport {
    const serializedTransfers = serializeReserveTransfers(transfers);
    const hashtransfers = ethers.keccak256(serializedTransfers);

    const totalAmountsMap = new Map<string, bigint>();
    const totalFeesMap = new Map<string, bigint>();

    for (const transfer of transfers) {
        const currencyAddr = transfer.currencyvalue.currency;
        const feeAddr = transfer.feecurrencyid;
        const amount = BigInt(transfer.currencyvalue.amount);
        const fees = BigInt(transfer.fees);

        totalAmountsMap.set(currencyAddr, (totalAmountsMap.get(currencyAddr) ?? 0n) + amount);
        totalAmountsMap.set(feeAddr, (totalAmountsMap.get(feeAddr) ?? 0n) + fees);
        totalFeesMap.set(feeAddr, (totalFeesMap.get(feeAddr) ?? 0n) + fees);
    }

    const ethSystemId = ethAddressToVAddress(chainConfig.vethIdHex, I_ADDR_VERSION);

    return {
        version: 1,
        flags: 2,
        sourcesystemid: ethSystemId,
        hashtransfers: removeHexPrefix(hashtransfers),
        destinationsystemid: chainConfig.verusSystemId,
        destinationcurrencyid: bridgeConverterActive
            ? chainConfig.bridgeId
            : chainConfig.verusSystemId,
        sourceheightstart: startHeight,
        sourceheightend: endHeight,
        numinputs: transfers.length,
        totalamounts: Array.from(totalAmountsMap.entries()).map(([currency, amount]) => ({
            currency: ethAddressToVAddress(currency, I_ADDR_VERSION),
            amount: Number(amount),
        })),
        totalfees: Array.from(totalFeesMap.entries()).map(([currency, amount]) => ({
            currency: ethAddressToVAddress(currency, I_ADDR_VERSION),
            amount: Number(amount),
        })),
        totalburned: [{ currency: '0x0000000000000000000000000000000000000000', amount: 0 }],
        firstinput: 1,
    };
}

/**
 * Serialize a raw cross-chain export to binary.
 * Format mirrors the old `serializeCrossChainExport()`.
 */
export function serializeCrossChainExport(cce: IRawCrossChainExport): Buffer {
    const parts: Buffer[] = [];

    // version (uint16 LE)
    const versionBuf = Buffer.alloc(2);
    versionBuf.writeUInt16LE(cce.version);
    parts.push(versionBuf);

    // flags (uint16 LE)
    const flagsBuf = Buffer.alloc(2);
    flagsBuf.writeUInt16LE(cce.flags);
    parts.push(flagsBuf);

    // sourcesystemid (20 bytes from base58)
    parts.push(fromBase58Check(cce.sourcesystemid).hash);

    // hashtransfers (32 bytes)
    parts.push(Buffer.from(cce.hashtransfers, 'hex'));

    // destinationsystemid (20 bytes from base58)
    parts.push(fromBase58Check(cce.destinationsystemid).hash);

    // destinationcurrencyid (20 bytes from base58)
    parts.push(fromBase58Check(cce.destinationcurrencyid).hash);

    // exporter: type 0x00 + address length 0x00
    parts.push(Buffer.from('0000', 'hex'));

    // firstinput (uint32 LE)
    const firstInputBuf = Buffer.alloc(4);
    firstInputBuf.writeUInt32LE(cce.firstinput);
    parts.push(firstInputBuf);

    // numinputs (uint32 LE)
    const numInputsBuf = Buffer.alloc(4);
    numInputsBuf.writeUInt32LE(cce.numinputs);
    parts.push(numInputsBuf);

    // sourceheightstart (varint)
    parts.push(writeVarInt(cce.sourceheightstart));

    // sourceheightend (varint)
    parts.push(writeVarInt(cce.sourceheightend));

    // totalfees as CCurrencyValueMap array
    parts.push(serializeCurrencyValueMapArray(cce.totalfees));

    // totalamounts as CCurrencyValueMap array
    parts.push(serializeCurrencyValueMapArray(cce.totalamounts));

    // totalburned (compactSize(1) + single CCurrencyValueMap)
    //
    // The count is written as a literal 1, so an empty totalburned would
    // claim an entry that is not there and desynchronise every field after
    // it. The previous code indexed [0] regardless and handed undefined to
    // the serializer, which threw with a property-access message.
    const totalburned = cce.totalburned[0];
    if (!totalburned) {
        throw new Error('Cross-chain export has no totalburned entry to serialize');
    }
    parts.push(writeCompactSize(1));
    parts.push(serializeSingleCurrencyValueMap(totalburned));

    // empty reserve transfers (compactSize(0))
    parts.push(Buffer.from([0x00]));

    return Buffer.concat(parts);
}

/**
 * Serialize raw contract reserve transfers for hashing.
 * Mirrors the old `serializeCReserveTransfers()`.
 */
export function serializeReserveTransfers(transfers: IContractTransfer[]): Buffer {
    const parts: Buffer[] = [];

    for (const t of transfers) {
        // version (varint)
        parts.push(writeVarInt(t.version));

        // currencyvalue: currency(20 bytes) + amount(varint)
        parts.push(Buffer.from(removeHexPrefix(t.currencyvalue.currency), 'hex'));
        parts.push(writeVarInt(Number(t.currencyvalue.amount)));

        // flags (varint)
        parts.push(writeVarInt(t.flags));

        // feecurrencyid (20 bytes)
        parts.push(Buffer.from(removeHexPrefix(t.feecurrencyid), 'hex'));

        // fees (varint)
        parts.push(writeVarInt(Number(t.fees)));

        // destination: type(1) + compactSize(len) + address bytes
        const destType = Buffer.alloc(1);
        destType.writeUInt8(t.destination.destinationtype);
        parts.push(destType);

        const destAddr = Buffer.from(removeHexPrefix(t.destination.destinationaddress), 'hex');
        const destLen =
            t.destination.destinationtype === DEST_REGISTERCURRENCY ||
            t.destination.destinationtype === DEST_REGISTERCURRENCY + FLAG_DEST_AUX
                ? destAddr.length
                : UINT160_LENGTH;
        parts.push(writeCompactSize(destLen));
        parts.push(destAddr);

        // destcurrencyid (20 bytes)
        parts.push(Buffer.from(removeHexPrefix(t.destcurrencyid), 'hex'));

        // secondreserveid (if RESERVE_TO_RESERVE flag)
        if ((t.flags & RESERVE_TO_RESERVE) === RESERVE_TO_RESERVE) {
            parts.push(Buffer.from(removeHexPrefix(t.secondreserveid), 'hex'));
        }

        // destsystemid (if CROSS_SYSTEM flag)
        if ((t.flags & CROSS_SYSTEM) === CROSS_SYSTEM && t.destsystemid) {
            parts.push(Buffer.from(removeHexPrefix(t.destsystemid), 'hex'));
        }
    }

    return Buffer.concat(parts);
}

/**
 * Convert raw contract transfers to Verus daemon JSON format.
 * Mirrors the old `createOutboundTransfers()`.
 */
export function createOutboundTransfers(transfers: IContractTransfer[]): IOutboundTransfer[] {
    return transfers.map((transfer) => {
        const flags = Number(transfer.flags);
        const currencyAddr = ethAddressToVAddress(
            transfer.currencyvalue.currency,
            I_ADDR_VERSION,
        );

        const outTransfer: IOutboundTransfer = {
            version: 1,
            currencyvalues: {
                [currencyAddr]: uint64ToVerusFloat(BigInt(transfer.currencyvalue.amount)),
            },
            flags,
            feecurrencyid: ethAddressToVAddress(transfer.feecurrencyid, I_ADDR_VERSION),
            fees: uint64ToVerusFloat(BigInt(transfer.fees)),
            destinationcurrencyid: '',
            destination: { type: 0, address: '' },
        };

        // Cross-system: add exportto
        if ((flags & CROSS_SYSTEM) === CROSS_SYSTEM) {
            outTransfer.exportto = ethAddressToVAddress(
                transfer.destsystemid,
                I_ADDR_VERSION,
            );
        }

        // Reserve-to-reserve: use secondreserveid as destination, destcurrencyid as via
        if ((flags & RESERVE_TO_RESERVE) === RESERVE_TO_RESERVE) {
            outTransfer.destinationcurrencyid = ethAddressToVAddress(
                transfer.secondreserveid,
                I_ADDR_VERSION,
            );
            outTransfer.via = ethAddressToVAddress(
                transfer.destcurrencyid,
                I_ADDR_VERSION,
            );
        } else {
            outTransfer.destinationcurrencyid = ethAddressToVAddress(
                transfer.destcurrencyid,
                I_ADDR_VERSION,
            );
        }

        // Parse destination address
        const destType = Number(transfer.destination.destinationtype);
        const destAddrHex = removeHexPrefix(transfer.destination.destinationaddress);

        // Primary address is first 40 hex chars (20 bytes)
        const primaryAddr = hexAddressToBase58(destType, destAddrHex.slice(0, 40));

        if (destAddrHex.length > 40) {
            // Extended destination: includes gateway + fees
            const gatewayHex = destAddrHex.slice(40, 80);
            const feesHex = destAddrHex.slice(120, 136);

            const destination: IOutboundDestination = {
                type: destType,
                address: primaryAddr,
                gateway: ethAddressToVAddress('0x' + gatewayHex, I_ADDR_VERSION),
                fees: parseInt(reverseHex(feesHex), 16) / Number(SATS_PER_COIN),
            };

            // Check for auxiliary destinations
            if ((destType & FLAG_DEST_AUX) === FLAG_DEST_AUX) {
                const auxType = parseInt(destAddrHex.slice(140, 142), 16);
                const auxAddr = hexAddressToBase58(auxType, destAddrHex.slice(144));
                destination.auxdests = [{ type: auxType, address: auxAddr }];
            }

            outTransfer.destination = destination;
        } else {
            outTransfer.destination = {
                type: destType,
                address: primaryAddr,
            };

            // No aux-dest branch here: this arm is reached only when
            // destAddrHex.length <= 40, and an aux destination needs the
            // extended 92-byte blob. The condition that used to sit here also
            // tested `destAddrHex.length > 40`, so it could never be true.
        }

        return outTransfer;
    });
}

/** Convert an Ethereum hex address to a Verus base58check address */
export function ethAddressToVAddress(hexAddress: string, version: number): string {
    const clean = removeHexPrefix(hexAddress);
    return toBase58Check(Buffer.from(clean, 'hex'), version);
}

/**
 * Convert a hex address to base58 based on destination type.
 * R-address type → R_ADDR_VERSION, I-address type → I_ADDR_VERSION,
 * ETH type → return raw hex.
 */
export function hexAddressToBase58(destType: number, hexAddress: string): string {
    const maskedType = destType & ADDRESS_TYPE_MASK;

    if ((maskedType & R_ADDRESS_TYPE) === R_ADDRESS_TYPE) {
        return ethAddressToVAddress('0x' + hexAddress, R_ADDR_VERSION);
    }
    if ((maskedType & I_ADDRESS_TYPE) === I_ADDRESS_TYPE) {
        return ethAddressToVAddress('0x' + hexAddress, I_ADDR_VERSION);
    }
    if ((maskedType & ETH_ADDRESS_TYPE) === ETH_ADDRESS_TYPE) {
        return '0x' + hexAddress;
    }

    return '0x' + hexAddress;
}

/** The 20-byte uint160 of a currency, given either a base58 address or 0x hex. */
function currencyHash(currency: string): Buffer {
    if (currency.startsWith('0x') || currency.startsWith('0X')) {
        return Buffer.from(removeHexPrefix(currency), 'hex');
    }
    return fromBase58Check(currency).hash;
}

/**
 * Serialize an array of {currency, amount} as a CCurrencyValueMap array.
 *
 * A CCurrencyValueMap is keyed by uint160, so its serialized order is defined
 * by the currency hash and must not depend on the order entries were added.
 * Callers build these maps by walking the transfer list, which yields
 * arrival order, so sorting here is what makes the output well-defined.
 */
export function serializeCurrencyValueMapArray(
    items: Array<{ currency: string; amount: number }>,
): Buffer {
    const parts: Buffer[] = [writeCompactSize(items.length)];

    const sorted = [...items].sort((a, b) =>
        Buffer.compare(currencyHash(a.currency), currencyHash(b.currency)),
    );

    for (const item of sorted) {
        parts.push(serializeSingleCurrencyValueMap(item));
    }

    return Buffer.concat(parts);
}

/** Serialize a single {currency, amount} as currency(20) + amount(uint64 LE) */
export function serializeSingleCurrencyValueMap(item: { currency: string; amount: number }): Buffer {
    const currencyBuf = currencyHash(item.currency);

    const amountBuf = Buffer.alloc(8);
    amountBuf.writeBigInt64LE(BigInt(item.amount));

    return Buffer.concat([currencyBuf, amountBuf]);
}
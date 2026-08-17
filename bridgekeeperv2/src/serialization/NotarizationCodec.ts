/**
 * NotarizationCodec — serialize/deserialize notarization data.
 *
 * Implements the Verus binary notarization format used by `setLatestData`.
 * Port of `utilities/notarizationSerializer.js`.
 *
 * Binary layout (serialize):
 *   varint(version) | varint(flags) | CTransferDestination(proposer)
 *   | uint160(currencyid) | CoinbaseCurrencyState
 *   | uint32(notarizationheight) | uint256(prevnotarizationtxid reversed)
 *   | uint32(prevnotarizationout) | uint256(hashprevcrossnotarization reversed)
 *   | uint32(prevheight) | CoinbaseCurrencyStates[] | ProofRoots[] | Nodes[]
 */

import { fromBase58Check, toBase58Check } from 'verus-typescript-primitives';
import {
    I_ADDRESS_VERSION as I_ADDR_VERSION,
    R_ADDRESS_VERSION as R_ADDR_VERSION,
} from '../config/vdxf-constants';
import {
    FLAG_START_NOTARIZATION,
    FLAG_LAUNCH_CONFIRMED,
    FLAG_LAUNCH_COMPLETE,
    FLAG_REFUNDING,
    FLAG_CONTRACT_UPGRADE,
    FLAG_FRACTIONAL,
} from '../config/constants';
import {
    writeVarInt,
    writeCompactSize,
    uint64ToVerusFloat,
    verusFloatToSats as convertToInt64,
} from './primitives';
import type {
    INotarization,
    IReserveCurrency,
    INotarizationProofRoot,
    INotarizationNode,
    ICurrencyState,
    ICoinbaseCurrencyState,
    ICurrencyStateEntry,
} from './types';

// ── Helpers ──────────────────────────────────────────────────

/** Reverse bytes in a hex string (pair-wise). */
function reverseBytes(hex: string): string {
    const m = hex.match(/.{2}/g);
    return m ? m.reverse().join('') : hex;
}

function removeHex(h: string): string {
    return h.startsWith('0x') || h.startsWith('0X') ? h.slice(2) : h;
}

function addHex(h: string): string {
    return h.startsWith('0x') ? h : '0x' + h;
}

/** Write a fixed-size unsigned integer (little-endian). */
function writeUInt(value: number | bigint | string, bits: number): Buffer {
    const v =
        typeof value === 'string'
            ? BigInt(value)
            : typeof value === 'number'
              ? BigInt(value)
              : value;
    switch (bits) {
        case 16: {
            const b = Buffer.alloc(2);
            b.writeUInt16LE(Number(v));
            return b;
        }
        case 32: {
            const b = Buffer.alloc(4);
            b.writeUInt32LE(Number(v));
            return b;
        }
        case 64: {
            const b = Buffer.alloc(8);
            b.writeBigInt64LE(v);
            return b;
        }
        case 160: {
            const s = v.toString(16).padStart(40, '0');
            return Buffer.from(s, 'hex');
        }
        case 256: {
            const s = removeHex(v.toString(16)).padStart(64, '0');
            return Buffer.from(s, 'hex');
        }
        default: {
            const b = Buffer.alloc(1);
            b.writeUInt8(Number(v));
            return b;
        }
    }
}

// ── Address types ────────────────────────────────────────────

const R_ADDRESS_TYPE = 2;
const I_ADDRESS_TYPE = 4;
const ETH_ADDRESS_TYPE = 9;
const FLAG_DEST_AUX = 64;

/** Encode a CTransferDestination. */
function serializeCTransferDestination(ctd: {
    type: number;
    address: string;
    auxdests?: Array<{ type: number; address: string }>;
}): Buffer {
    const typeB = Buffer.alloc(1);
    typeB.writeUInt8(ctd.type);
    if (ctd.type === 0) return typeB;

    let destination: Buffer;
    const typeMask = ctd.type & 0x7f;
    if (
        (typeMask & I_ADDRESS_TYPE) === I_ADDRESS_TYPE ||
        (typeMask & R_ADDRESS_TYPE) === R_ADDRESS_TYPE
    ) {
        destination = fromBase58Check(removeHex(ctd.address)).hash;
    } else if ((typeMask & ETH_ADDRESS_TYPE) === ETH_ADDRESS_TYPE) {
        destination = Buffer.from(removeHex(ctd.address), 'hex');
    } else {
        destination = fromBase58Check(removeHex(ctd.address)).hash;
    }

    let out = Buffer.concat([typeB, writeCompactSize(destination.length), destination]);

    if ((ctd.type & FLAG_DEST_AUX) === FLAG_DEST_AUX && ctd.auxdests) {
        const parts: Buffer[] = [];
        for (const aux of ctd.auxdests) {
            const subType = Buffer.alloc(1);
            subType.writeUInt8(aux.type);
            const subMask = aux.type & 0x7f;
            let subDest: Buffer;
            if (
                (subMask & I_ADDRESS_TYPE) === I_ADDRESS_TYPE ||
                (subMask & R_ADDRESS_TYPE) === R_ADDRESS_TYPE
            ) {
                subDest = fromBase58Check(removeHex(aux.address)).hash;
            } else {
                subDest = Buffer.from(removeHex(aux.address), 'hex');
            }
            const item = Buffer.concat([subType, writeCompactSize(subDest.length), subDest]);
            parts.push(Buffer.concat([writeCompactSize(item.length), item]));
        }
        out = Buffer.concat([out, writeCompactSize(ctd.auxdests.length), ...parts]);
    }

    return out;
}

// ── Currency state serialization ─────────────────────────

function isFractional(flags: number): boolean {
    return (flags & FLAG_FRACTIONAL) === FLAG_FRACTIONAL;
}

function serializeReserveCurrenciesArray(items: Array<{ currencyid: string }>): Buffer {
    let out = writeCompactSize(items.length);
    for (const item of items) {
        out = Buffer.concat([out, fromBase58Check(item.currencyid).hash]);
    }
    return out;
}

function serializeReserveWeightsArray(items: Array<{ weight: string | number }>): Buffer {
    let out = writeCompactSize(items.length);
    for (const item of items) {
        out = Buffer.concat([out, writeUInt(convertToInt64(item.weight), 32)]);
    }
    return out;
}

function serializeReservesArray(items: Array<{ reserves: string | number }>): Buffer {
    let out = writeCompactSize(items.length);
    for (const item of items) {
        out = Buffer.concat([out, writeUInt(convertToInt64(item.reserves), 64)]);
    }
    return out;
}

function serializeIntArray(
    currencies: Record<string, ICurrencyStateEntry> | undefined,
    field: keyof ICurrencyStateEntry,
    bits: number,
): Buffer {
    if (!currencies) return Buffer.alloc(1);
    const entries = Object.entries(currencies);
    let out = writeCompactSize(entries.length);
    for (const [, currency] of entries) {
        out = Buffer.concat([out, writeUInt(convertToInt64(currency[field]), bits)]);
    }
    return out;
}

/** Serialize a CCoinbaseCurrencyState (CurrencyState + coinbase extra fields). */
function serializeCoinbaseCurrencyState(cs: ICoinbaseCurrencyState): Buffer {
    let out = serializeCurrencyState(cs);

    out = Buffer.concat([out, writeUInt(convertToInt64(cs.primarycurrencyout), 64)]);
    out = Buffer.concat([out, writeUInt(convertToInt64(cs.preconvertedout), 64)]);
    out = Buffer.concat([out, writeUInt(convertToInt64(cs.primarycurrencyfees), 64)]);
    out = Buffer.concat([out, writeUInt(convertToInt64(cs.primarycurrencyconversionfees), 64)]);

    const curr = cs.currencies;
    out = Buffer.concat([out, serializeIntArray(curr, 'reservein', 64)]);
    out = Buffer.concat([out, serializeIntArray(curr, 'primarycurrencyin', 64)]);
    out = Buffer.concat([out, serializeIntArray(curr, 'reserveout', 64)]);
    out = Buffer.concat([out, serializeIntArray(curr, 'lastconversionprice', 64)]);
    out = Buffer.concat([out, serializeIntArray(curr, 'viaconversionprice', 64)]);
    out = Buffer.concat([out, serializeIntArray(curr, 'fees', 64)]);
    out = Buffer.concat([out, serializeIntArray(curr, 'priorweights', 32)]);
    out = Buffer.concat([out, serializeIntArray(curr, 'conversionfees', 64)]);

    return out;
}

/** Serialize a CCurrencyState (base, without coinbase fields). */
function serializeCurrencyState(cs: ICurrencyState): Buffer {
    let out = writeUInt(cs.version, 16);
    out = Buffer.concat([out, writeUInt(cs.flags, 16)]);
    out = Buffer.concat([out, fromBase58Check(removeHex(cs.currencyid)).hash]);

    // No `?? []` default. It used to be written here, but the assertion binds
    // tighter than `??`, so the left side was already non-nullable and the
    // default was dead code — an absent field threw on the next `.length`
    // rather than serializing as empty. That happens to be what the legacy
    // does too: it hands the field straight to serializeReserveCurrenciesArray
    // (notarizationSerializer.js:94-100), which reads `.length` off it. Making
    // the default live would serialize a currency state the legacy refuses.
    const items = isFractional(cs.flags) ? cs.reservecurrencies : cs.launchcurrencies;
    if (!items) {
        throw new Error(
            `Currency state ${cs.currencyid} has no ` +
                `${isFractional(cs.flags) ? 'reservecurrencies' : 'launchcurrencies'} to serialize`,
        );
    }

    out = Buffer.concat([out, serializeReserveCurrenciesArray(items)]);
    out = Buffer.concat([out, serializeReserveWeightsArray(items)]);
    out = Buffer.concat([out, serializeReservesArray(items)]);

    out = Buffer.concat([out, writeVarInt(Number(convertToInt64(cs.initialsupply)))]);
    out = Buffer.concat([out, writeVarInt(Number(convertToInt64(cs.emitted)))]);
    out = Buffer.concat([out, writeVarInt(Number(convertToInt64(cs.supply)))]);

    return out;
}

/** Serialize the currencystates map/array. */
function serializeCoinbaseCurrencyStates(states: unknown): Buffer {
    // The old code supports both array-of-objects and object-map formats
    let items: Array<Record<string, ICoinbaseCurrencyState> | ICoinbaseCurrencyState>;
    if (Array.isArray(states)) {
        items = states as Array<Record<string, ICoinbaseCurrencyState>>;
    } else if (states && typeof states === 'object') {
        // Object format: { iAddr: state, ... } → array of single-key objects
        items = Object.values(states as Record<string, ICoinbaseCurrencyState>);
    } else {
        items = [];
    }

    let out = writeCompactSize(items.length);
    for (const item of items) {
        let stateObj: ICoinbaseCurrencyState;
        if (Array.isArray(states)) {
            // Array format: each item is { iAddr: stateObj }. The map key is
            // NOT written — see the note above serializeCProofRootArray. The
            // currency state carries its own currencyid anyway.
            const wrapper = item as Record<string, ICoinbaseCurrencyState>;
            const key = Object.keys(wrapper)[0];
            const wrapped = key === undefined ? undefined : wrapper[key];
            if (!wrapped) {
                throw new Error('Currency state entry has no currency id key');
            }
            stateObj = wrapped;
        } else {
            stateObj = item as ICoinbaseCurrencyState;
        }
        out = Buffer.concat([out, serializeCoinbaseCurrencyState(stateObj)]);
    }
    return out;
}

/**
 * Serialize proof roots array.
 *
 * These are `std::map` members on the Verus side, but the wire format the
 * on-chain NotarizationSerializer accepts does NOT carry the map key before
 * each entry — an entry begins directly with its version. Confirmed against
 * accepted calldata: the no-key layout parses a real 1108-byte accepted
 * notarization to an exact fit. The same applies to currency states above.
 */
function serializeCProofRootArray(roots: INotarizationProofRoot[]): Buffer {
    let out = writeCompactSize(roots.length);
    for (const item of roots) {
        out = Buffer.concat([out, writeUInt(item.version as number, 16)]);
        out = Buffer.concat([out, writeUInt(item.type as number, 16)]);
        out = Buffer.concat([out, fromBase58Check(item.systemid as string).hash]);
        out = Buffer.concat([out, writeUInt(item.height as number, 32)]);
        out = Buffer.concat([out, Buffer.from(reverseBytes(item.stateroot as string), 'hex')]);
        out = Buffer.concat([out, Buffer.from(reverseBytes(item.blockhash as string), 'hex')]);
        out = Buffer.concat([
            out,
            Buffer.from(reverseBytes((item.power as string).padStart(64, '0')), 'hex'),
        ]);
        if ((item.type as number) === 2) {
            // Ethereum type: include gas price
            out = Buffer.concat([out, writeUInt(convertToInt64(item.gasprice as string), 64)]);
        }
    }
    return out;
}

/** Serialize nodes array. */
function serializeNodes(nodes: INotarizationNode[] | undefined): Buffer {
    if (!nodes) {
        // The legacy reads `.length` off this straight away
        // (notarizationSerializer.js:156), so a notarization without nodes
        // fails on both sides. Said by name rather than as a TypeError.
        throw new Error('Notarization has no nodes to serialize');
    }
    let out = writeCompactSize(nodes.length);
    for (const item of nodes) {
        const addr = Buffer.from(item.networkaddress, 'utf-8');
        out = Buffer.concat([out, writeCompactSize(addr.length), addr]);
        out = Buffer.concat([out, fromBase58Check(item.nodeidentity).hash]);
    }
    return out;
}

// ── Deserialization helpers ─────────────────────────────────

/** Reader state wrapping a Buffer with advancing position. */
class BufReader {
    buf: Buffer;
    pos = 0;

    constructor(buf: Buffer) {
        this.buf = buf;
    }

    readUInt8(): number {
        return this.buf.readUInt8(this.pos++);
    }
    readUInt16LE(): number {
        const v = this.buf.readUInt16LE(this.pos);
        this.pos += 2;
        return v;
    }
    readUInt32LE(): number {
        const v = this.buf.readUInt32LE(this.pos);
        this.pos += 4;
        return v;
    }
    readBigInt64LE(): bigint {
        const v = this.buf.readBigInt64LE(this.pos);
        this.pos += 8;
        return v;
    }
    readBigUInt64LE(): bigint {
        const v = this.buf.readBigUInt64LE(this.pos);
        this.pos += 8;
        return v;
    }

    readBytes(n: number): Buffer {
        const s = this.buf.subarray(this.pos, this.pos + n);
        this.pos += n;
        return Buffer.from(s);
    }

    /**
     * Read a Bitcoin-style varint.
     *
     * Accumulated in BigInt. The previous `n = (n * 128) | (ch & 0x7f)`
     * looked like arithmetic but `|` coerces both operands to int32, so every
     * value above 2^31 came back mangled: a currency supply of 1,000,000
     * coins (1e14 sats) decoded as 2.76447232. The legacy does this in BigInt
     * (utils.js:293) and is correct.
     */
    readVarInt(): number {
        let n = 0n;
        for (;;) {
            const ch = this.readUInt8();
            n = n * 128n + BigInt(ch & 0x7f);
            if (ch & 0x80) n++;
            else break;
        }
        if (n > BigInt(Number.MAX_SAFE_INTEGER)) {
            throw new Error(`varint ${n} exceeds the safe integer range`);
        }
        return Number(n);
    }

    readCompactSize(): number {
        const first = this.readUInt8();
        if (first < 253) return first;
        if (first === 253) return this.readUInt16LE();
        if (first === 254) return this.readUInt32LE();
        return Number(this.readBigUInt64LE());
    }

    readUInt160Hex(): string {
        return this.readBytes(20).toString('hex');
    }
    readUInt256Hex(): string {
        return this.readBytes(32).toString('hex');
    }
}

function hexToIAddress(hex: string): string {
    return toBase58Check(Buffer.from(hex.padStart(40, '0'), 'hex'), I_ADDR_VERSION);
}

/** Compute notarization flags from boolean properties. */
function notarizationFlagsFromObj(obj: {
    launchcleared?: unknown;
    launchconfirmed?: unknown;
    launchcomplete?: unknown;
    refunding?: unknown;
    contractupgrade?: unknown;
}): number {
    let flags = obj.launchcleared ? FLAG_START_NOTARIZATION : 0;
    flags += obj.launchconfirmed ? FLAG_LAUNCH_CONFIRMED : 0;
    flags += obj.launchcomplete ? FLAG_LAUNCH_COMPLETE : 0;
    flags += obj.refunding ? FLAG_REFUNDING : 0;
    flags += obj.contractupgrade ? FLAG_CONTRACT_UPGRADE : 0;
    return flags;
}

// ── Public API ──────────────────────────────────────────────

export class NotarizationCodec {
    /**
     * Serialize a notarization object to a `0x`-prefixed hex string.
     * Accepts the Verus daemon JSON format.
     */
    static serialize(notarization: INotarization): string {
        // No `?? 1`. The legacy is writeVarInt(notarization.version) with no
        // default (notarizationSerializer.js:15), and writeVarInt returns a
        // single 0x00 for any falsy input — so an absent version serializes
        // as 0 there and would have serialized as 1 here. Number(undefined)
        // is NaN, which writeVarInt also treats as falsy, so this matches on
        // both the present and the absent path.
        let out = writeVarInt(Number(notarization.version));
        out = Buffer.concat([out, writeVarInt(notarizationFlagsFromObj(notarization))]);
        out = Buffer.concat([out, serializeCTransferDestination(notarization.proposer)]);
        out = Buffer.concat([out, fromBase58Check(notarization.currencyid).hash]);
        out = Buffer.concat([out, serializeCoinbaseCurrencyState(notarization.currencystate)]);
        out = Buffer.concat([out, writeUInt(notarization.notarizationheight, 32)]);
        out = Buffer.concat([
            out,
            Buffer.from(reverseBytes(notarization.prevnotarizationtxid), 'hex'),
        ]);
        out = Buffer.concat([out, writeUInt(notarization.prevnotarizationout, 32)]);
        out = Buffer.concat([
            out,
            Buffer.from(reverseBytes(notarization.hashprevcrossnotarization), 'hex'),
        ]);
        out = Buffer.concat([out, writeUInt(notarization.prevheight, 32)]);
        out = Buffer.concat([out, serializeCoinbaseCurrencyStates(notarization.currencystates)]);
        out = Buffer.concat([out, serializeCProofRootArray(notarization.proofroots)]);
        // Same dead `?? []` as in serializeCurrencyState: the assertion made
        // it unreachable. The legacy passes notarization.nodes straight into
        // serializeNodes (notarizationSerializer.js:38, :156), which reads
        // `.length`, so a notarization without nodes fails on both sides.
        out = Buffer.concat([out, serializeNodes(notarization.nodes)]);

        return addHex(out.toString('hex'));
    }

    /**
     * Deserialize a hex notarization into the Verus daemon JSON format.
     */
    static deserialize(hex: string): INotarization {
        const r = new BufReader(Buffer.from(removeHex(hex), 'hex'));
        // Partial while it is being filled, in wire order — see
        // deserializeCurrencyState for why this is not one object literal.
        const result: Partial<INotarization> = {};

        result.version = r.readVarInt();
        const flags = r.readVarInt();

        // Set boolean flags
        if (flags & FLAG_START_NOTARIZATION) result.launchcleared = true;
        if (flags & FLAG_LAUNCH_CONFIRMED) result.launchconfirmed = true;
        if (flags & FLAG_LAUNCH_COMPLETE) result.launchcomplete = true;
        if (flags & FLAG_REFUNDING) result.refunding = true;
        if (flags & FLAG_CONTRACT_UPGRADE) result.contractupgrade = true;

        // proposer
        result.proposer = deserializeCTransferDestination(r);

        // currencyid
        result.currencyid = hexToIAddress(r.readUInt160Hex());

        // currencystate
        result.currencystate = deserializeCoinbaseCurrencyState(r);

        // notarizationheight
        result.notarizationheight = r.readUInt32LE();

        // prevnotarizationtxid (reversed)
        result.prevnotarizationtxid = reverseBytes(r.readUInt256Hex());

        // prevnotarizationout
        result.prevnotarizationout = r.readUInt32LE();

        // hashprevcrossnotarization (reversed)
        result.hashprevcrossnotarization = reverseBytes(r.readUInt256Hex());

        // prevheight
        result.prevheight = r.readUInt32LE();

        // currencystates
        result.currencystates = deserializeCoinbaseCurrencyStates(r);

        // proofroots
        result.proofroots = deserializeProofRoots(r);

        // nodes
        result.nodes = deserializeProofNodes(r);

        return result as INotarization;
    }
}

// ── Deserialization functions ───────────────────────────────

function deserializeCTransferDestination(r: BufReader): { type: number; address: string } {
    const type = r.readUInt8();
    if (type === 0) return { type, address: '' };

    const len = r.readCompactSize();
    const dest = r.readBytes(len);

    const typeMask = type & 0x7f;
    let address: string;
    if ((typeMask & I_ADDRESS_TYPE) === I_ADDRESS_TYPE) {
        address = toBase58Check(dest, I_ADDR_VERSION);
    } else if ((typeMask & R_ADDRESS_TYPE) === R_ADDRESS_TYPE) {
        address = toBase58Check(dest, R_ADDR_VERSION);
    } else {
        address = '0x' + dest.toString('hex');
    }

    // Skip auxdests if present
    if ((type & FLAG_DEST_AUX) === FLAG_DEST_AUX) {
        const auxCount = r.readCompactSize();
        for (let i = 0; i < auxCount; i++) {
            const auxLen = r.readCompactSize();
            r.readBytes(auxLen); // skip
        }
    }

    return { type, address };
}

function deserializeCoinbaseCurrencyState(r: BufReader): ICoinbaseCurrencyState {
    // Built through Partial rather than as one literal: every read below
    // advances the reader, so the assignments have to stay in wire order and
    // an object literal would invite reordering them.
    const state = deserializeCurrencyState(r) as Partial<ICoinbaseCurrencyState>;

    state.primarycurrencyout = uint64ToVerusFloat(r.readBigInt64LE());
    state.preconvertedout = uint64ToVerusFloat(r.readBigInt64LE());
    state.primarycurrencyfees = uint64ToVerusFloat(r.readBigInt64LE());
    state.primarycurrencyconversionfees = uint64ToVerusFloat(r.readBigInt64LE());

    const currencyItems = isFractional(state.flags ?? 0)
        ? state.reservecurrencies
        : state.launchcurrencies;

    if (!currencyItems) {
        // Not `?? []`. An empty list makes deserializeCurrenciesMap read
        // nothing while the wire still announces counts, which desynchronises
        // the reader for everything after it — silently. Unreachable today
        // (the same flags choose the list in both directions), and it stays
        // that way by failing rather than defaulting.
        throw new Error(
            `Currency state ${state.currencyid ?? '<unknown>'} has no currency list to read`,
        );
    }
    state.currencies = deserializeCurrenciesMap(r, currencyItems);

    return state as ICoinbaseCurrencyState;
}

function deserializeCurrencyState(r: BufReader): ICurrencyState {
    const state: Partial<ICurrencyState> = {};
    state.version = r.readUInt16LE();
    state.flags = r.readUInt16LE();
    state.currencyid = hexToIAddress(r.readUInt160Hex());

    const frac = isFractional(state.flags);
    const ids = deserializeReserveCurrenciesArray(r);
    const weights = deserializeReserveWeightsArray(r);
    const reserves = deserializeReservesArray(r);

    const items: IReserveCurrency[] = [];
    for (let i = 0; i < ids.length; i++) {
        items.push({
            currencyid: ids[i] ?? '',
            weight: weights[i] ?? '',
            reserves: reserves[i] ?? '',
        });
    }

    if (frac) {
        state.reservecurrencies = items;
    } else {
        state.launchcurrencies = items;
    }

    state.initialsupply = uint64ToVerusFloat(BigInt(r.readVarInt()));
    state.emitted = uint64ToVerusFloat(BigInt(r.readVarInt()));
    state.supply = uint64ToVerusFloat(BigInt(r.readVarInt()));

    return state as ICurrencyState;
}

function deserializeReserveCurrenciesArray(r: BufReader): string[] {
    const count = r.readCompactSize();
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
        ids.push(hexToIAddress(r.readUInt160Hex()));
    }
    return ids;
}

function deserializeReserveWeightsArray(r: BufReader): string[] {
    const count = r.readCompactSize();
    const weights: string[] = [];
    for (let i = 0; i < count; i++) {
        weights.push(uint64ToVerusFloat(BigInt(r.readUInt32LE())));
    }
    return weights;
}

function deserializeReservesArray(r: BufReader): string[] {
    const count = r.readCompactSize();
    const reserves: string[] = [];
    for (let i = 0; i < count; i++) {
        reserves.push(uint64ToVerusFloat(r.readBigInt64LE()));
    }
    return reserves;
}

function deserializeCurrenciesMap(
    r: BufReader,
    currencyItems: Array<{ currencyid: string }>,
): Record<string, ICurrencyStateEntry> {
    // `satisfies`, not a plain array: these names index ICurrencyStateEntry,
    // and the read order below is the wire order. A typo or a missing field
    // is a compile error rather than a silently absent value.
    const fields64 = [
        'reservein',
        'primarycurrencyin',
        'reserveout',
        'lastconversionprice',
        'viaconversionprice',
        'fees',
    ] satisfies Array<keyof ICurrencyStateEntry>;
    const fields32 = ['priorweights'] satisfies Array<keyof ICurrencyStateEntry>;
    const fieldsConv = ['conversionfees'] satisfies Array<keyof ICurrencyStateEntry>;

    // Built up field by field, in wire order: the reads below must happen in
    // the order the format defines them, so each currency starts empty and is
    // filled as its arrays are read.
    const result: Record<string, Partial<ICurrencyStateEntry>> = {};
    for (const item of currencyItems) {
        result[item.currencyid] = {};
    }

    // Read each field array in order.
    //
    // The bound is on the loop, so an announced count larger than
    // currencyItems stops early and leaves the rest of that array unread —
    // desynchronising the reader for everything after it. That is inherited
    // behaviour, unchanged here, and it is why the caller now refuses to pass
    // an empty list rather than defaulting to one. `assign` guards the
    // assignment; it does not make the read safe.
    const assign = (index: number, field: keyof ICurrencyStateEntry, value: string): void => {
        const item = currencyItems[index];
        if (!item) return;
        const target = result[item.currencyid];
        if (!target) return;
        target[field] = value;
    };

    for (const field of fields64) {
        const count = r.readCompactSize();
        for (let i = 0; i < count && i < currencyItems.length; i++) {
            assign(i, field, uint64ToVerusFloat(r.readBigInt64LE()));
        }
    }

    for (const field of fields32) {
        const count = r.readCompactSize();
        for (let i = 0; i < count && i < currencyItems.length; i++) {
            assign(i, field, uint64ToVerusFloat(BigInt(r.readUInt32LE())));
        }
    }

    for (const field of fieldsConv) {
        const count = r.readCompactSize();
        for (let i = 0; i < count && i < currencyItems.length; i++) {
            assign(i, field, uint64ToVerusFloat(r.readBigInt64LE()));
        }
    }

    return result as Record<string, ICurrencyStateEntry>;
}

function deserializeCoinbaseCurrencyStates(
    r: BufReader,
): Array<Record<string, ICoinbaseCurrencyState>> {
    const count = r.readCompactSize();
    const result: Array<Record<string, ICoinbaseCurrencyState>> = [];
    for (let i = 0; i < count; i++) {
        // No map key on the wire; the state's own currencyid supplies it.
        const state = deserializeCoinbaseCurrencyState(r);
        result.push({ [state.currencyid]: state });
    }
    return result;
}

function deserializeProofRoots(r: BufReader): INotarizationProofRoot[] {
    const count = r.readCompactSize();
    const roots: INotarizationProofRoot[] = [];
    for (let i = 0; i < count; i++) {
        // No map key on the wire; each entry begins with its version.
        const root: Partial<INotarizationProofRoot> = {};
        root.version = r.readUInt16LE();
        root.type = r.readUInt16LE();
        root.systemid = hexToIAddress(r.readUInt160Hex());
        root.height = r.readUInt32LE();
        root.stateroot = reverseBytes(r.readUInt256Hex());
        root.blockhash = reverseBytes(r.readUInt256Hex());
        root.power = reverseBytes(r.readUInt256Hex());
        if (root.type === 2) {
            root.gasprice = uint64ToVerusFloat(r.readBigInt64LE());
        }
        roots.push(root as INotarizationProofRoot);
    }
    return roots;
}

function deserializeProofNodes(
    r: BufReader,
): Array<{ networkaddress: string; nodeidentity: string }> {
    const count = r.readCompactSize();
    const nodes: Array<{ networkaddress: string; nodeidentity: string }> = [];
    for (let i = 0; i < count; i++) {
        const strLen = r.readCompactSize();
        const networkaddress = r.readBytes(strLen).toString('utf8');
        const nodeidentity = hexToIAddress(r.readUInt160Hex());
        nodes.push({ networkaddress, nodeidentity });
    }
    return nodes;
}

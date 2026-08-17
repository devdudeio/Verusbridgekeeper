/**
 * Encoding primitives shared by every serializer.
 *
 * These were duplicated across the codebase — writeCompactSize in four
 * places, writeVarInt in two, the satoshi/float conversions in six — and the
 * copies had already drifted. Two of those divergences are resolved here
 * rather than carried forward; both are documented at their definitions,
 * because "which copy wins" is a claim about the wire format and not a
 * tidying decision.
 *
 * Nothing in this module does I/O or reads a clock. Every function is
 * covered by a golden vector produced by executing the legacy
 * implementation; see tests/golden/primitives.test.ts.
 */

/** Satoshis per coin. */
export const SATS_PER_COIN = 100_000_000n;

/**
 * Write a Bitcoin-style variable-length integer.
 *
 * Both previous copies were identical, and both match the legacy
 * (utils.js:273). The `& 0x7f` is safe despite operating on a JS number:
 * it only ever reads the low 7 bits, which survive int32 coercion for any
 * value exactly representable as a double. Verified byte-identical to a
 * BigInt implementation across 0 … 2^53-1.
 */
export function writeVarInt(value: number): Buffer {
    if (!value) return Buffer.from([0x00]);

    const tmp: number[] = [];
    let n = value;
    let len = 0;

    while (true) {
        tmp[len] = (n & 0x7f) | (len ? 0x80 : 0x00);
        if (n <= 0x7f) break;
        n = Math.floor(n / 128) - 1;
        len++;
    }

    return Buffer.from(tmp.reverse());
}

/**
 * Write a Bitcoin-style compact size integer.
 *
 * RESOLVED DIVERGENCE. The two copies disagreed above 2^32: the export
 * serializer wrote a 32-bit payload into the 9-byte frame (and therefore
 * threw), while the notarization codec wrote a full 64-bit value. The legacy
 * writes a 32-bit payload and throws (utils.js:309), so the export
 * behaviour is the one that matches the counterparty and is kept.
 *
 * The difference is unreachable in practice — these encode array lengths —
 * but a silent disagreement about a shared encoder is exactly what this
 * module exists to prevent. Pinned in tests/golden/primitives.test.ts.
 */
export function writeCompactSize(value: number): Buffer {
    if (value < 253) {
        const buf = Buffer.alloc(1);
        buf.writeUInt8(value);
        return buf;
    }
    if (value <= 0xffff) {
        const buf = Buffer.alloc(3);
        buf.writeUInt8(253);
        buf.writeUInt16LE(value, 1);
        return buf;
    }
    if (value <= 0xffffffff) {
        const buf = Buffer.alloc(5);
        buf.writeUInt8(254);
        buf.writeUInt32LE(value, 1);
        return buf;
    }
    const buf = Buffer.alloc(9);
    buf.writeUInt8(255);
    buf.writeUInt32LE(value, 1);
    return buf;
}

/**
 * Convert a satoshi amount to the Verus float string "X.XXXXXXXX".
 *
 * RESOLVED DIVERGENCE. The notarization copy computed the whole part with
 * BigInt division and then prefixed a minus, so a negative amount came out
 * as "--1.50000000" — faithfully reproducing a legacy defect
 * (utils.js:58-62). The export copy takes the absolute value first and is
 * correct. The correct one is kept.
 *
 * Amounts on these paths come from uint fields, so negatives are not
 * reachable today; recorded so nobody restores the defect in the name of
 * parity. tests/golden/uint64-to-verus-float.json holds the legacy's output
 * including the defective case.
 */
export function uint64ToVerusFloat(amount: bigint): string {
    const isNegative = amount < 0n;
    const absAmount = isNegative ? -amount : amount;

    const whole = absAmount / SATS_PER_COIN;
    let decimal = (absAmount % SATS_PER_COIN).toString();

    while (decimal.length < 8) {
        decimal = '0' + decimal;
    }

    return (isNegative ? '-' : '') + whole.toString() + '.' + decimal;
}

/**
 * Convert a Verus float string "X.XXXXXXXX" to satoshis.
 *
 * All three previous copies were byte-identical, so there is nothing to
 * resolve here. Fractional digits beyond eight are truncated, not rounded,
 * matching the legacy.
 */
export function verusFloatToSats(vf: string | number): bigint {
    const s = String(vf);
    const [whole = '0', frac = ''] = s.split('.');
    const fracPad = frac.padEnd(8, '0').slice(0, 8);
    return BigInt(whole) * SATS_PER_COIN + BigInt(fracPad);
}

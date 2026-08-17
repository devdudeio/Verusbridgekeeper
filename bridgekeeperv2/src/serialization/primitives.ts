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
 * Convert a Verus amount to satoshis. The legacy's `convertToInt64`.
 *
 * The legacy is one line (utils.js:247):
 *
 *     BigNumber(inputNumber).multipliedBy(100000000).toFixed(0)
 *
 * and its two properties are load-bearing. It carries the sign through the
 * multiplication, and `toFixed(0)` rounds ROUND_HALF_UP — away from zero when
 * equidistant — rather than truncating.
 *
 * All three copies inherited by the rewrite did neither. They split on '.',
 * padded the fraction to eight digits and added the two halves:
 *
 *     BigInt(whole) * 1e8 + BigInt(fracPad)
 *
 * For a negative amount that adds the fraction to a negative whole instead of
 * subtracting it, and when the whole part is "-0" the sign is lost entirely
 * because BigInt('-0') is 0n. Executed against the legacy's own bignumber.js:
 *
 *     input             legacy          previous
 *     -1.5              -150000000      -50000000
 *     -0.5              -50000000        50000000   (sign inverted)
 *     -0.00000001       -1               1          (sign inverted)
 *     -123.45678912     -12345678912    -12254321088
 *     0.000000005        1               0          (rounding)
 *     0.999999995        100000000       99999999   (rounding)
 *     1e-9               0               throws
 *
 * These bytes are consensus: this feeds the 64-bit fields of a notarization —
 * weights, reserves, primarycurrencyout, preconvertedout, fees, supply,
 * gasprice — via NotarizationCodec. Both implementations write them with the
 * *signed* writeBigInt64LE and read them back with readBigInt64LE, so a
 * negative amount is a shape the format expects, not an impossible one.
 *
 * Exponent notation is accepted because BigNumber accepts it. Input that is
 * not a decimal number throws here; the legacy produces the string "NaN" and
 * throws one frame later in BigInt(), so this is the same outcome reported
 * earlier.
 *
 * Pinned by tests/golden/fixtures/verus-float-to-sats.json, produced by
 * executing the legacy.
 */
export function verusFloatToSats(vf: string | number): bigint {
    const s = String(vf).trim();
    const parsed = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(s);
    const intPart = parsed?.[2] ?? '';
    const fracPart = parsed?.[3] ?? '';
    if (!parsed || (intPart === '' && fracPart === '')) {
        throw new Error(`Not a decimal amount: ${s}`);
    }

    const digits = BigInt(intPart + fracPart);
    const exponent = parsed[4] ? parseInt(parsed[4], 10) : 0;
    // Where the decimal point sits, counted from the right of `digits`, after
    // applying any exponent. Multiplying by 1e8 moves it eight places.
    const shift = 8 - (fracPart.length - exponent);

    let sats: bigint;
    if (shift >= 0) {
        sats = digits * 10n ** BigInt(shift);
    } else {
        // More precision than a satoshi can hold. Round half-up on the
        // magnitude, which is what rounding away from zero means once the
        // sign is applied separately.
        const divisor = 10n ** BigInt(-shift);
        const quotient = digits / divisor;
        const remainder = digits % divisor;
        sats = remainder * 2n >= divisor ? quotient + 1n : quotient;
    }

    return parsed[1] === '-' ? -sats : sats;
}

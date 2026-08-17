/**
 * Golden vectors — encoding primitives.
 *
 * The expected values in tests/golden/fixtures/ were produced by executing
 * the legacy JavaScript implementation (../../utils.js) and recording its
 * output. They are committed as data so CI never needs the legacy runtime.
 *
 * These primitives sit under every serialized structure the bridge produces,
 * so a change here moves bytes in notarizations and cross-chain exports
 * alike. Under invariant I1 they may not be modified without a vector
 * demonstrating what the change does.
 */

import { describe, it, expect } from 'vitest';
import {
    writeVarInt,
    writeCompactSize,
    uint64ToVerusFloat,
    verusFloatToSats,
} from '../../src/serialization/primitives';

import varintVectors from './fixtures/varint.json';
import compactSizeVectors from './fixtures/compactsize.json';
import floatVectors from './fixtures/uint64-to-verus-float.json';
import satsVectors from './fixtures/verus-float-to-sats.json';

describe('golden: writeVarInt', () => {
    it.each(Object.entries(varintVectors.vectors))(
        'writeVarInt(%s) === %s (legacy utils.js:273)',
        (input, expected) => {
            expect(writeVarInt(Number(input)).toString('hex')).toBe(expected);
        },
    );
});

describe('golden: writeCompactSize', () => {
    it.each(Object.entries(compactSizeVectors.vectors))(
        'writeCompactSize(%s) === %s (legacy utils.js:309)',
        (input, expected) => {
            expect(writeCompactSize(Number(input)).toString('hex')).toBe(expected);
        },
    );

    it('throws at 2^32, exactly as the legacy does', () => {
        // The >= 2^32 branch allocates a 9-byte frame but writes the payload
        // with writeUInt32LE, so it throws rather than encoding. The legacy
        // has the same defect and throws with the same message, verified by
        // running it:
        //
        //   legacy writeCompactSize(4294967295) = feffffffff
        //   legacy writeCompactSize(4294967296) THREW: The value of "value"
        //     is out of range. It must be >= 0 and <= 4294967295.
        //
        // Pinned as a shared limit. Neither side can encode a compact size at
        // or above 2^32, and no real length comes close.
        expect(writeCompactSize(0xffffffff).toString('hex')).toBe('feffffffff');
        expect(() => writeCompactSize(0x1_0000_0000)).toThrow(/out of range/);
    });
});

describe('golden: uint64ToVerusFloat', () => {
    const { '-150000000': _legacyNegative, ...nonNegative } = floatVectors.vectors;

    it.each(Object.entries(nonNegative))(
        'uint64ToVerusFloat(%s) === %s (legacy utils.js:52)',
        (input, expected) => {
            expect(uint64ToVerusFloat(BigInt(input))).toBe(expected);
        },
    );

    it('formats negative amounts correctly, where the legacy does not', () => {
        // Legacy utils.js:58-62 prepends a minus to a string that already has
        // one and yields "--1.50000000". This implementation is correct.
        // Amounts on this path come from uint contract fields, so the case is
        // not reachable today; recorded so the defect is not reintroduced in
        // the name of parity.
        expect(floatVectors.vectors['-150000000']).toBe('--1.50000000');
        expect(uint64ToVerusFloat(-150000000n)).toBe('-1.50000000');
    });
});

describe('golden: verusFloatToSats', () => {
    // The legacy is BigNumber(x).multipliedBy(1e8).toFixed(0) (utils.js:247).
    // toFixed(0) rounds ROUND_HALF_UP — away from zero when equidistant — and
    // BigNumber carries the sign through the multiplication. The three copies
    // the rewrite inherited did neither: they added a padded fraction to a
    // signed whole, so every negative amount was wrong and '-0.5' came out
    // positive.
    //
    // This feeds the signed 64-bit fields of a notarization, so a divergence
    // here is a divergence in consensus bytes.
    it.each(Object.entries(satsVectors.vectors))(
        'verusFloatToSats(%s) === %s',
        (input, expected) => {
            expect(verusFloatToSats(input)).toBe(BigInt(expected));
        },
    );

    it('rejects input that is not a decimal amount', () => {
        // The legacy yields the string "NaN" and throws one frame later in
        // BigInt(); this reports the same failure at the boundary.
        expect(() => verusFloatToSats('not-a-number')).toThrow(/Not a decimal amount/);
        expect(() => verusFloatToSats('')).toThrow(/Not a decimal amount/);
    });

    it('round-trips through uint64ToVerusFloat for negative amounts', () => {
        expect(uint64ToVerusFloat(verusFloatToSats('-1.50000000'))).toBe('-1.50000000');
        expect(uint64ToVerusFloat(verusFloatToSats('-0.00000001'))).toBe('-0.00000001');
    });
});

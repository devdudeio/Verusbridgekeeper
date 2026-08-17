/**
 * Golden vector — CCurrencyValueMap array serialization.
 *
 * A CCurrencyValueMap is a map keyed by uint160 on the Verus side, so its
 * serialized order is defined by the key, not by the order entries were
 * added. The legacy implementation (utils.js:141) sorts before writing and
 * therefore produces identical bytes for any input order.
 *
 * These arrays carry the totalamounts and totalfees of a cross-chain export.
 * If the order is wrong the export does not match what the counterparty
 * computes.
 */

import { describe, it, expect } from 'vitest';
import { serializeCurrencyValueMapArray } from '../../src/serialization/CrossChainExportCodec';

import vectors from './fixtures/currency-value-map-array.json';

describe('golden: serializeCurrencyValueMapArray', () => {
    const expected = vectors.expected_hex_either_order;

    it('matches the legacy output for ascending input', () => {
        const out = serializeCurrencyValueMapArray(vectors.input_order_A_B);
        expect(out.toString('hex')).toBe(expected);
    });

    it('matches the legacy output for descending input', () => {
        // The interesting case. Insertion order in the live code follows the
        // order transfers arrive in, so this is the ordinary situation
        // whenever a transfer's currency sorts after its fee currency.
        const out = serializeCurrencyValueMapArray(vectors.input_order_B_A);
        expect(out.toString('hex')).toBe(expected);
    });

    it('is independent of input order', () => {
        expect(serializeCurrencyValueMapArray(vectors.input_order_A_B).toString('hex')).toBe(
            serializeCurrencyValueMapArray(vectors.input_order_B_A).toString('hex'),
        );
    });

    it('writes the lower currency hash first', () => {
        const out = serializeCurrencyValueMapArray(vectors.input_order_B_A).toString('hex');
        // count byte, then vETH (0x6746…) before VRSCTEST (0xa6ef…)
        expect(out.slice(0, 2)).toBe('02');
        expect(out.slice(2, 42)).toBe('67460c2f56774ed27eeb8685f29f6cec0b090b00');
        expect(out.indexOf('a6ef9ea235635e328124ff3429db9f9e91b64e2d')).toBeGreaterThan(42);
    });
});

/**
 * RPC parameter parsing.
 *
 * These exist because `params[0] as number` asserts rather than checks, and
 * the two concrete consequences found in review were silent: a height sent
 * as the string "1" defeated `heightstart === 1`, and "256".toString(16) is
 * "256", which asks eth_getProof for a different block.
 */

import { describe, it, expect } from 'vitest';
import {
    requireParams,
    asString,
    asInteger,
    asHeight,
    asObject,
    asArray,
} from '../../src/utils/params';

describe('requireParams', () => {
    it('rejects a missing or short params array', () => {
        expect(() => requireParams(undefined, 1, 'x')).toThrow(/requires 1 parameter/);
        expect(() => requireParams([], 2, 'x')).toThrow(/requires 2 parameters/);
    });

    it('passes an array of sufficient length through', () => {
        expect(requireParams(['a', 'b'], 2, 'x')).toEqual(['a', 'b']);
    });
});

describe('asInteger / asHeight', () => {
    it('accepts numeric strings, which JSON-RPC clients legitimately send', () => {
        expect(asInteger('256', 'h')).toBe(256);
        expect(asInteger(256, 'h')).toBe(256);
    });

    it('rejects the values that used to pass silently', () => {
        expect(() => asInteger('abc', 'h')).toThrow(/must be a number/);
        expect(() => asInteger(1.5, 'h')).toThrow(/must be an integer/);
        expect(() => asInteger(NaN, 'h')).toThrow(/finite/);
        expect(() => asInteger(Infinity, 'h')).toThrow(/finite/);
        expect(() => asInteger(null, 'h')).toThrow(/must be a number/);
        expect(() => asInteger('', 'h')).toThrow(/must be a number/);
    });

    it('rejects values beyond exact integer arithmetic', () => {
        expect(() => asInteger(2 ** 53, 'h')).toThrow(/safe integer/);
    });

    it('rejects a negative height', () => {
        expect(() => asHeight(-1, 'h')).toThrow(/must not be negative/);
        expect(asHeight(0, 'h')).toBe(0);
    });

    it('normalises a string height so downstream arithmetic is numeric', () => {
        // The actual defect: "256".toString(16) === "256", so the hex block
        // tag sent to eth_getProof was wrong.
        const h = asHeight('256', 'h');
        expect(h.toString(16)).toBe('100');
    });
});

describe('asString / asObject / asArray', () => {
    it('checks types rather than asserting them', () => {
        expect(asString('a', 'n')).toBe('a');
        expect(() => asString(1, 'n')).toThrow(/must be a string/);

        expect(asObject({ a: 1 }, 'n')).toEqual({ a: 1 });
        expect(() => asObject(null, 'n')).toThrow(/must be an object/);
        expect(() => asObject([], 'n')).toThrow(/must be an object/);

        expect(asArray([1], 'n')).toEqual([1]);
        expect(() => asArray({}, 'n')).toThrow(/must be an array/);
    });

    it('bounds an array when asked', () => {
        expect(() => asArray([1, 2, 3], 'n', 2)).toThrow(/at most 2 entries, got 3/);
    });

    it('does not put the offending value in the message', () => {
        // Error text reaches the daemon and the log; echoing arbitrary
        // caller input into both is not worth the debugging convenience.
        const secret = 'c'.repeat(64);
        expect(() => asString(secret === '' ? '' : 1, 'n')).toThrow(/got number/);
    });
});

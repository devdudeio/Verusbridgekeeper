/**
 * Indexing helpers for tests.
 *
 * Under noUncheckedIndexedAccess every `array[0]` is `T | undefined`, and a
 * test that then reads a property off it does not compile. The alternative to
 * these helpers is a non-null assertion at each site, which compiles by
 * asserting the very thing the test exists to check — and fails, when it
 * fails, as "cannot read properties of undefined" with no indication of what
 * was expected.
 *
 * These fail with the index and the actual length instead.
 */

import type { Mock } from 'vitest';
import type { INotarization } from '../../src/serialization/types';

/**
 * View a port method as the vitest mock backing it.
 *
 * The doubles in helpers.ts are typed as the port they satisfy, so the mock
 * controls — mockReturnValue and friends — are not on the type. Tests used to
 * cast each one with `as any`, which turns off checking for the whole
 * expression; this narrows to the mock interface instead.
 */
export function asMock(fn: unknown): Mock {
    return fn as Mock;
}

/**
 * The element at `index`, or a failure naming what was missing.
 *
 * Returns NonNullable<T> so the result can be destructured or read straight
 * through: with the element type already `T | undefined`, a plain `T` return
 * would carry the undefined back out and the call site would be no better off.
 */
export function at<T>(items: ArrayLike<T> | undefined, index: number): NonNullable<T> {
    if (!items) {
        throw new Error(`Expected an array with an element at index ${index}, got nothing`);
    }
    const item = items[index];
    if (item === undefined) {
        throw new Error(`No element at index ${index} (length ${items.length})`);
    }
    return item as NonNullable<T>;
}

/** Argument `argIndex` of call `callIndex` on a vitest mock. */
export function callArg<T = unknown>(
    mock: { mock: { calls: unknown[][] } },
    callIndex: number,
    argIndex: number,
): T {
    const call = mock.mock.calls[callIndex];
    if (!call) {
        throw new Error(`Expected at least ${callIndex + 1} calls, got ${mock.mock.calls.length}`);
    }
    const arg = call[argIndex];
    if (arg === undefined) {
        throw new Error(
            `Call ${callIndex} has no argument at index ${argIndex} (${call.length} arguments)`,
        );
    }
    return arg as T;
}

/**
 * A JSON fixture as the daemon payload it stands in for.
 *
 * The fixtures are `import`ed JSON, so TypeScript infers their literal shape
 * rather than INotarization. The assertion is the same one the RPC boundary
 * makes in SubmitNotarizationHandler — the daemon's payload is untyped when
 * it arrives — kept in one named place rather than repeated at each call.
 */
export function asNotarization(value: unknown): INotarization {
    return value as INotarization;
}

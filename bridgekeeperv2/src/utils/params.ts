/**
 * RPC parameter parsing.
 *
 * Handlers received `unknown[]` straight off the wire and reached into it
 * with `params[0] as string`, which asserts rather than checks. A daemon
 * sending a height as a JSON string, or a param array of the wrong shape,
 * produced either a confusing TypeError deep inside a serializer or — worse —
 * a silently wrong result: `heightstart === 1` is false for `"1"`, and
 * `"256".toString(16)` is `"256"`, which selects a different block.
 *
 * These helpers are deliberately small and throw plain Errors. RpcServer
 * turns a thrown error into the daemon's `{result:{error:true,message}}`
 * envelope, so a bad parameter now produces a clear message instead of a
 * stack trace from three layers down.
 */

/** Assert that the params array exists and has at least `count` entries. */
export function requireParams(
    params: unknown[] | undefined,
    count: number,
    usage: string,
): unknown[] {
    if (!params || params.length < count) {
        throw new Error(`${usage} requires ${count} parameter${count === 1 ? '' : 's'}`);
    }
    return params;
}

/** Read a string parameter. */
export function asString(value: unknown, name: string): string {
    if (typeof value !== 'string') {
        throw new Error(`${name} must be a string, got ${describe(value)}`);
    }
    return value;
}

/**
 * Read an integer parameter, accepting the numeric strings a JSON-RPC client
 * may legitimately send. Rejects fractions, NaN and anything unsafe, so a
 * value that reaches block-height arithmetic is always an exact integer.
 */
export function asInteger(value: unknown, name: string): number {
    let n: number;
    if (typeof value === 'number') {
        n = value;
    } else if (typeof value === 'string' && value.trim() !== '') {
        n = Number(value);
        // A string that is not a number at all reads better as "must be a
        // number" than as "must be finite".
        if (Number.isNaN(n)) {
            throw new Error(`${name} must be a number, got ${describe(value)}`);
        }
    } else {
        throw new Error(`${name} must be a number, got ${describe(value)}`);
    }

    if (!Number.isFinite(n)) throw new Error(`${name} must be a finite number`);
    if (!Number.isInteger(n)) throw new Error(`${name} must be an integer, got ${n}`);
    if (!Number.isSafeInteger(n)) throw new Error(`${name} is outside the safe integer range`);
    return n;
}

/** Read a non-negative integer parameter. */
export function asHeight(value: unknown, name: string): number {
    const n = asInteger(value, name);
    if (n < 0) throw new Error(`${name} must not be negative, got ${n}`);
    return n;
}

/** Read an object parameter (not null, not an array). */
export function asObject(value: unknown, name: string): Record<string, unknown> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error(`${name} must be an object, got ${describe(value)}`);
    }
    return value as Record<string, unknown>;
}

/** Read an array parameter, optionally bounded. */
export function asArray(value: unknown, name: string, maxLength?: number): unknown[] {
    if (!Array.isArray(value)) {
        throw new Error(`${name} must be an array, got ${describe(value)}`);
    }
    if (maxLength !== undefined && value.length > maxLength) {
        throw new Error(`${name} must contain at most ${maxLength} entries, got ${value.length}`);
    }
    return value;
}

/** A short, safe description of a value for an error message. */
function describe(value: unknown): string {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'an array';
    return typeof value;
}

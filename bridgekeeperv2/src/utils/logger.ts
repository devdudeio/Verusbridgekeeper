/**
 * Minimal structured logger.
 *
 * Deliberately dependency-free. The daemon path has ~30 log statements; that
 * does not justify pino, and every ESM-only dependency added so far has cost
 * a lazy-import workaround under this CommonJS target.
 *
 * What it provides that `console.log` did not:
 *   - levels, so debug output can be turned off without deleting it
 *   - a timestamp on every line
 *   - redaction of secrets, applied to the whole record
 *   - an optional correlation id, so one RPC request can be followed
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/**
 * Keys whose values are never printed. Matched case-insensitively against the
 * whole key, so `privatekey`, `PrivateKey` and `rpcPassword` all redact.
 */
const SECRET_KEY = /(privatekey|rpcpassword|userpass|password|secret|authorization|mnemonic|seed)/i;

/**
 * Values that look like key material even when the key name does not say so —
 * e.g. an ethers error quoting the argument it rejected.
 */
const SECRET_VALUE = /\b(0x)?[0-9a-fA-F]{64}\b/g;

const REDACTED = '[redacted]';

/** Replace anything that looks like a secret, at any depth. */
export function redact(value: unknown, depth = 0): unknown {
    if (depth > 6) return value;

    if (typeof value === 'string') {
        return value.replace(SECRET_VALUE, REDACTED);
    }
    if (typeof value === 'bigint') {
        // JSON.stringify throws on bigint; a log line must never be the thing
        // that breaks the process.
        return `${value}n`;
    }
    if (Array.isArray(value)) {
        return value.map((v) => redact(v, depth + 1));
    }
    if (value instanceof Error) {
        return { name: value.name, message: redact(value.message, depth + 1) };
    }
    if (value && typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            out[k] = SECRET_KEY.test(k) ? REDACTED : redact(v, depth + 1);
        }
        return out;
    }
    return value;
}

export interface ILogger {
    debug(message: string, fields?: Record<string, unknown>): void;
    info(message: string, fields?: Record<string, unknown>): void;
    warn(message: string, fields?: Record<string, unknown>): void;
    error(message: string, fields?: Record<string, unknown>): void;
    /** Derive a logger that stamps every record with additional fields. */
    child(fields: Record<string, unknown>): ILogger;
}

class Logger implements ILogger {
    constructor(
        private readonly minLevel: LogLevel | undefined,
        private readonly base: Record<string, unknown> = {},
    ) {}

    private write(level: LogLevel, message: string, fields?: Record<string, unknown>): void {
        // Resolved per record, not at construction. Module-level loggers are
        // built when their module is imported, which happens before the CLI
        // has parsed --debug, so a level fixed at construction could never
        // reflect it.
        const threshold = this.minLevel ?? currentLevel;
        if (LEVEL_ORDER[level] < LEVEL_ORDER[threshold]) return;

        const record = {
            ts: new Date().toISOString(),
            level,
            msg: message,
            ...this.base,
            ...(fields ?? {}),
        };

        const line = JSON.stringify(redact(record));
        if (level === 'error' || level === 'warn') console.error(line);
        else console.log(line);
    }

    debug(message: string, fields?: Record<string, unknown>): void {
        this.write('debug', message, fields);
    }
    info(message: string, fields?: Record<string, unknown>): void {
        this.write('info', message, fields);
    }
    warn(message: string, fields?: Record<string, unknown>): void {
        this.write('warn', message, fields);
    }
    error(message: string, fields?: Record<string, unknown>): void {
        this.write('error', message, fields);
    }

    child(fields: Record<string, unknown>): ILogger {
        return new Logger(this.minLevel, { ...this.base, ...fields });
    }
}

function parseLevel(value: string | undefined): LogLevel {
    return value && value in LEVEL_ORDER ? (value as LogLevel) : 'info';
}

/** Level used by loggers created without an explicit one. */
let currentLevel: LogLevel = parseLevel(process.env['LOG_LEVEL']);

/**
 * Set the level for every logger that did not pin its own.
 *
 * Called by the CLI once flags are parsed, which is necessarily after the
 * module-level loggers have been constructed.
 */
export function setLogLevel(level: LogLevel): void {
    currentLevel = level;
}

/**
 * Create a logger. Without an explicit level it follows the process-wide
 * level, which starts from LOG_LEVEL and can be changed by setLogLevel.
 */
export function createLogger(level?: LogLevel, base?: Record<string, unknown>): ILogger {
    return new Logger(level, base);
}

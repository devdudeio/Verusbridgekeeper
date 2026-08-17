/**
 * Logger, with the emphasis on redaction.
 *
 * Invariant I4 says key material must never reach a log, and until now
 * nothing enforced that mechanically.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { createLogger, redact, setLogLevel } from '../../src/utils/logger';
import { at } from '../helpers';

/** A 64-hex-character string, i.e. shaped exactly like a private key. */
const KEY_SHAPED = 'a'.repeat(64);

function captureLine(fn: (log: ReturnType<typeof createLogger>) => void, level = 'debug' as const) {
    const out: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((l: unknown) => {
        out.push(String(l));
    });
    const err = vi.spyOn(console, 'error').mockImplementation((l: unknown) => {
        out.push(String(l));
    });
    fn(createLogger(level));
    log.mockRestore();
    err.mockRestore();
    return out;
}

afterEach(() => vi.restoreAllMocks());

describe('redaction', () => {
    it('redacts by key name, whatever the case', () => {
        const r = redact({ privatekey: 'abc', rpcPassword: 'x', userpass: 'y' }) as Record<
            string,
            unknown
        >;
        expect(r['privatekey']).toBe('[redacted]');
        expect(r['rpcPassword']).toBe('[redacted]');
        expect(r['userpass']).toBe('[redacted]');
    });

    it('redacts key-shaped values even under an innocent key name', () => {
        // ethers quotes the argument it rejected, so the key can arrive
        // inside an ordinary message string.
        const r = redact({ message: `invalid private key: ${KEY_SHAPED}` }) as Record<
            string,
            unknown
        >;
        expect(String(r['message'])).not.toContain(KEY_SHAPED);
        expect(String(r['message'])).toContain('[redacted]');
    });

    it('reaches into nested structures and arrays', () => {
        const r = redact({ a: { b: [{ privatekey: 'p' }, `key ${KEY_SHAPED}`] } });
        const s = JSON.stringify(r);
        expect(s).not.toContain(KEY_SHAPED);
        expect(s).not.toContain('"p"');
    });

    it('survives a bigint rather than throwing', () => {
        // JSON.stringify throws on bigint; a log line must never be the thing
        // that takes the process down.
        expect(() => JSON.stringify(redact({ gasUsed: 123n }))).not.toThrow();
        expect(JSON.stringify(redact({ gasUsed: 123n }))).toContain('123n');
    });

    it('does not recurse forever on a cycle', () => {
        const a: Record<string, unknown> = {};
        a['self'] = a;
        expect(() => redact(a)).not.toThrow();
    });
});

describe('logger', () => {
    it('emits one JSON line per record with level and timestamp', () => {
        const line = at(
            captureLine((log) => log.info('hello', { n: 1 })),
            0,
        );
        const parsed = JSON.parse(line);
        expect(parsed.level).toBe('info');
        expect(parsed.msg).toBe('hello');
        expect(parsed.n).toBe(1);
        expect(typeof parsed.ts).toBe('string');
    });

    it('never writes a secret it was handed', () => {
        const [line] = captureLine((log) =>
            log.error('startup failed', { privatekey: KEY_SHAPED, detail: KEY_SHAPED }),
        );
        expect(line).not.toContain(KEY_SHAPED);
    });

    it('honours the minimum level', () => {
        const out: string[] = [];
        vi.spyOn(console, 'log').mockImplementation((l: unknown) => void out.push(String(l)));
        createLogger('warn').info('should not appear');
        createLogger('warn').debug('nor this');
        expect(out).toHaveLength(0);
    });

    it('sends warn and error to stderr', () => {
        const logged: string[] = [];
        const errored: string[] = [];
        vi.spyOn(console, 'log').mockImplementation((l: unknown) => void logged.push(String(l)));
        vi.spyOn(console, 'error').mockImplementation((l: unknown) => void errored.push(String(l)));

        const log = createLogger('debug');
        log.info('a');
        log.error('b');

        expect(logged).toHaveLength(1);
        expect(errored).toHaveLength(1);
    });

    it('stamps child fields on every record', () => {
        const line = at(
            captureLine((log) => log.child({ reqId: 'r-1' }).info('handled')),
            0,
        );
        expect(JSON.parse(line).reqId).toBe('r-1');
    });
});

describe('runtime level', () => {
    it('follows setLogLevel for loggers that did not pin a level', () => {
        // Module-level loggers are constructed when their module is imported,
        // which is before the CLI has parsed --debug. A level fixed at
        // construction could never reflect the flag.
        const out: string[] = [];
        vi.spyOn(console, 'log').mockImplementation((l: unknown) => void out.push(String(l)));

        const log = createLogger(); // no explicit level
        setLogLevel('warn');
        log.info('suppressed');
        expect(out).toHaveLength(0);

        setLogLevel('debug');
        log.info('emitted');
        expect(out).toHaveLength(1);

        setLogLevel('info'); // restore the default for other tests
    });

    it('does not override a logger that pinned its own level', () => {
        const out: string[] = [];
        vi.spyOn(console, 'log').mockImplementation((l: unknown) => void out.push(String(l)));

        const pinned = createLogger('error');
        setLogLevel('debug');
        pinned.info('still suppressed');
        expect(out).toHaveLength(0);

        setLogLevel('info');
    });
});

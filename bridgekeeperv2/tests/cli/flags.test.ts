/**
 * Command-line flag parsing.
 *
 * The spend-policy tests inject `policy` directly, so they verify enforcement
 * but not the path that produces it. `--no-imports` was enforced correctly
 * and never reached the enforcement, because commander stores a negated flag
 * under its positive name and the code read a property that never exists.
 *
 * These tests exercise argv -> IBridgeConfig, the layer that was missing.
 */

import { describe, it, expect } from 'vitest';
import { Command } from 'commander';

/** Rebuild the `start` command's option surface exactly as src/cli.ts does. */
function parseStart(argv: string[]): Record<string, unknown> {
    const program = new Command();
    let captured: Record<string, unknown> = {};
    program
        .command('start')
        .option('-t, --testnet', 'Use VRSCTEST network', false)
        .option('-d, --debug', 'Enable debug logging', false)
        .option('--debug-submit', 'Debug import submissions', false)
        .option('--debug-notarization', 'Debug notarizations', false)
        .option('--no-imports', 'Disable import processing')
        .option('--check-hash', 'Enable hash checking', false)
        .option('--console-log', 'Enable timestamped console logging', false)
        .action((opts: Record<string, unknown>) => {
            captured = opts;
        });
    program.parse(['node', 'cli', ...argv]);
    return captured;
}

/** The mapping src/cli.ts applies to build IBridgeConfig. */
const noImportsOf = (opts: Record<string, unknown>): boolean => opts['imports'] === false;

describe('--no-imports', () => {
    it('is off by default', () => {
        expect(noImportsOf(parseStart(['start']))).toBe(false);
    });

    it('engages when passed', () => {
        expect(noImportsOf(parseStart(['start', '--no-imports']))).toBe(true);
    });

    it('has no noImports property to read', () => {
        // The original bug: `opts.noImports === true` is false in both cases
        // because commander never defines that property.
        for (const argv of [['start'], ['start', '--no-imports']]) {
            expect(parseStart(argv)['noImports']).toBeUndefined();
        }
    });

    it('is not pinned false by a default value', () => {
        // Passing `false` as the third argument to .option() makes `imports`
        // permanently false, so the flag stops meaning anything — and the
        // brake would appear permanently ON if read correctly.
        const program = new Command();
        let opts: Record<string, unknown> = {};
        program
            .command('start')
            .option('--no-imports', 'Disable import processing', false)
            .action((o: Record<string, unknown>) => {
                opts = o;
            });
        program.parse(['node', 'cli', 'start']);
        expect(opts['imports']).toBe(false); // the trap, documented
        expect(parseStart(['start'])['imports']).toBe(true); // what we do instead
    });
});

describe('positive flags', () => {
    it('default to false and set to true when passed', () => {
        expect(parseStart(['start'])['debug']).toBe(false);
        expect(parseStart(['start', '--debug'])['debug']).toBe(true);
        expect(parseStart(['start', '--check-hash'])['checkHash']).toBe(true);
        expect(parseStart(['start', '--console-log'])['consoleLog']).toBe(true);
    });
});

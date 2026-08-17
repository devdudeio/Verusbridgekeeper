import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
    test: {
        setupFiles: ['tests/setup.ts'],
        include: ['tests/**/*.test.ts'],
        globals: true,
        coverage: {
            provider: 'v8',
            include: ['src/**'],
            reporter: ['text-summary', 'html'],
            /**
             * A ratchet, not a target. These are the numbers the suite
             * actually reaches today, rounded down by a point; a change that
             * drops below them fails rather than being noticed later.
             *
             * They are measured over all of src, which includes the
             * interactive cli-tools — 634 statements that are driven by
             * inquirer prompts and have no tests. Over the daemon alone the
             * same run reports 70.7% statements and 71.7% lines. Both numbers
             * are worth knowing: the low one is the honest total, the high
             * one is what the code that runs unattended is covered to.
             */
            thresholds: {
                statements: 53,
                // A point lower than the others' margin, deliberately. Every
                // defensive guard added without a test for its unreachable
                // arm costs branch coverage — the guards added while enabling
                // noUncheckedIndexedAccess took this from 48.76% to 48.2% on
                // their own. The floor is here to catch a regression in
                // tested behaviour, not to make adding a guard a CI failure.
                branches: 46,
                functions: 55,
                lines: 53,
            },
        },
    },
    resolve: {
        alias: {
            '@config': path.resolve(__dirname, 'src/config'),
            '@server': path.resolve(__dirname, 'src/server'),
            '@ethereum': path.resolve(__dirname, 'src/ethereum'),
            '@bridge': path.resolve(__dirname, 'src/bridge'),
            '@serialization': path.resolve(__dirname, 'src/serialization'),
            '@cache': path.resolve(__dirname, 'src/cache'),
            '@utils': path.resolve(__dirname, 'src/utils'),
            '@cli-tools': path.resolve(__dirname, 'src/cli-tools'),
            '@types': path.resolve(__dirname, 'src/types'),
        },
    },
});

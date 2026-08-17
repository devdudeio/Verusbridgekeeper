#!/usr/bin/env node
/**
 * CLI entry point for the Verus Bridge Keeper.
 *
 * Usage:
 *   npx ts-node src/cli.ts start                  # Start on mainnet (VRSC)
 *   npx ts-node src/cli.ts start --testnet         # Start on testnet (VRSCTEST)
 *   npx ts-node src/cli.ts start --debug           # Start with debug logging
 *   npx ts-node src/cli.ts tools                   # Open interactive tools menu
 *   npx ts-node src/cli.ts tools --testnet         # Tools menu in testnet mode
 */

import { Command } from 'commander';
import { BridgeKeeper } from './index';
import { IBridgeConfig, Ticker } from './types/common';
import { setLogLevel } from './utils/logger';

// Last-resort diagnostics. Without these a rejected promise or an uncaught
// throw anywhere in the reconnect, heartbeat or request-queue machinery ends
// the process with no explanation in the log, which is indistinguishable from
// a clean shutdown to anything watching it.
process.on('unhandledRejection', (reason: unknown) => {
    console.error(
        '[fatal] Unhandled promise rejection:',
        reason instanceof Error ? (reason.stack ?? reason.message) : reason,
    );
});

process.on('uncaughtException', (err: Error) => {
    // Process state is undefined after an uncaught throw, so exit rather than
    // limp on holding a signing key. Exiting non-zero also lets a supervisor
    // distinguish this from the `stop` RPC.
    console.error('[fatal] Uncaught exception:', err.stack ?? err.message);
    process.exit(1);
});

const program = new Command();

program
    .name('bridgekeeper')
    .description('Verus-Ethereum Bridge Keeper v2')
    .version('2.0.0');

program
    .command('start')
    .description('Start the bridge keeper server')
    .option('-t, --testnet', 'Use VRSCTEST network', false)
    .option('-d, --debug', 'Enable debug logging', false)
    .option('--debug-submit', 'Debug import submissions', false)
    .option('--debug-notarization', 'Debug notarizations', false)
    // No default value: commander stores a negated flag under its positive
    // name, so this populates `imports`, defaulting to true and becoming
    // false when --no-imports is passed. Supplying `false` as the default
    // pins `imports` to false and makes the flag meaningless.
    .option('--no-imports', 'Disable import processing')
    .option('--check-hash', 'Enable hash checking', false)
    .option('--console-log', 'Enable timestamped console logging', false)
    .action(async (cmdOpts) => {
        const opts = cmdOpts;
        const ticker: Ticker = opts.testnet ? 'VRSCTEST' : 'VRSC';

        // Make the documented flags mean something: the level has to be set
        // here, after parsing, because module-level loggers are constructed
        // when their module is imported.
        if (opts.debug || opts.consoleLog) setLogLevel('debug');

        const config: IBridgeConfig = {
            ticker,
            debug: opts.debug,
            debugSubmit: opts.debugSubmit,
            debugNotarization: opts.debugNotarization,
            // commander stores --no-imports under `imports`; there is no
            // `noImports` property, so the previous `opts.noImports === true`
            // was always false and the brake never engaged.
            noImports: opts.imports === false,
            checkHash: opts.checkHash,
            consoleLog: opts.consoleLog,
        };

        console.log(`Starting Bridgekeeper on ${ticker}...`);

        const bridge = new BridgeKeeper();
        const result = await bridge.start(config);

        if (result instanceof Error) {
            console.error('Failed to start:', result.message);
            process.exit(1);
        }

        // Handle graceful shutdown
        // An RPC `stop` tears everything down; without this the process would
        // stay alive with no listener and no Ethereum connection, held open
        // by process.stdin.resume() below — a zombie a supervisor reports as
        // healthy.
        bridge.onShutdownComplete = (code: number) => process.exit(code);

        const shutdown = async () => {
            console.log('\nShutting down...');
            const result = await bridge.stop();
            process.exit(result instanceof Error ? 1 : 0);
        };

        process.on('SIGINT', () => void shutdown());
        process.on('SIGTERM', () => void shutdown());

        // Keep the process alive
        process.stdin.resume();
    });

program
    .command('tools')
    .description('Open interactive tools menu')
    .option('-t, --testnet', 'Use VRSCTEST network', false)
    .action(async (cmdOpts) => {
        const ticker: Ticker = cmdOpts.testnet ? 'VRSCTEST' : 'VRSC';

        const { CliMenu } = await import('./cli-tools/index');
        const menu = new CliMenu(ticker);
        await menu.run();
    });

program
    .command('status')
    .description('Check the bridge keeper status')
    .option('-t, --testnet', 'Use VRSCTEST network', false)
    .action(async (cmdOpts) => {
        const ticker: Ticker = cmdOpts.testnet ? 'VRSCTEST' : 'VRSC';

        // For status, we need to make an RPC call to a running instance
        // This is a convenience command that connects to the RPC server
        console.log(`Checking Bridgekeeper status on ${ticker}...`);
        console.log('(Status check requires a running instance — use RPC call to getinfo)');
    });

// Parse args — if no command given, show help
program.parse(process.argv);

if (!process.argv.slice(2).length) {
    program.help();
}

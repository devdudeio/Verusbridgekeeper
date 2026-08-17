/**
 * CLI tool type definitions.
 */

import { ethers } from 'ethers';
import { Ticker } from '../types/common';
import type { IDelegatorContract } from '../ethereum/delegator';

/** Shared context passed to all CLI tools */
export interface IToolContext {
    /** Network ticker (VRSC or VRSCTEST) */
    ticker: Ticker;
    /** WebSocket URL for the Ethereum node */
    ethNodeUrl: string;
    /** Delegator contract address */
    delegatorAddress: string;
    /** Private key (64 hex chars, no 0x prefix). Optional — read-only tools work without it. */
    privateKey?: string;
    /** Verus daemon RPC credentials (if available) */
    verusDaemonRpc?: {
        url: string;
        user: string;
        password: string;
    };
}

/** Interface that all CLI tools must implement */
export interface ICliTool {
    /** Display name in the menu */
    readonly name: string;
    /** Short description */
    readonly description: string;
    /** Detailed help text shown when the tool is selected */
    readonly help: string;
    /** Category for menu grouping */
    readonly category: ToolCategory;
    /** Execute the tool interactively */
    run(ctx: IToolContext): Promise<void>;
}

/** Tool categories for menu grouping */
export enum ToolCategory {
    ContractUpgrade = 'Contract Upgrade',
    IdentityManagement = 'Identity Management',
    FinancialOperations = 'Financial Operations',
    Diagnostics = 'Diagnostics',
    Configuration = 'Configuration',
}

/** Message shown when a private key is required but not configured. */
export const NO_KEY_MESSAGE =
    'A private key must be set in veth.conf to run transactions. Read-only operations are still available.';

/**
 * Helper: create a read-only ethers.js WebSocket provider + delegator contract.
 * No private key needed — suitable for view/read-only operations.
 * Callers must call provider.destroy() when finished.
 */
export async function createReadOnlyProvider(ctx: IToolContext): Promise<{
    provider: ethers.WebSocketProvider;
    delegator: IDelegatorContract;
}> {
    const abi = await import('../../abi/VerusDelegator.json');
    const provider = new ethers.WebSocketProvider(ctx.ethNodeUrl);
    await readyOrDestroy(provider);
    const delegator = new ethers.Contract(
        ctx.delegatorAddress,
        abi.default,
        provider,
    ) as IDelegatorContract;
    return { provider, delegator };
}

/**
 * Wait until a freshly built provider can answer a call.
 *
 * The tools used `await provider.ready`, which in ethers v6 is a boolean
 * getter, not a promise — the await resolved immediately and a tool pointed
 * at a dead endpoint proceeded to its first contract call before failing.
 * Same defect, and same fix, as EthereumProvider.waitUntilReady.
 */
async function waitUntilReady(provider: ethers.WebSocketProvider): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await Promise.race([
            provider.getBlockNumber(),
            new Promise<never>((_resolve, reject) => {
                timer = setTimeout(
                    () => reject(new Error('Timed out connecting to the Ethereum node')),
                    READY_TIMEOUT_MS,
                );
            }),
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

/** How long a tool waits for the node before giving up. */
const READY_TIMEOUT_MS = 15_000;

/**
 * Wait for the node, closing the socket if it never answers.
 *
 * Callers destroy the provider in a `finally` around the object this module
 * returns, so a throw from inside the builder happens before they hold it —
 * leaving an open WebSocket that keeps the process alive with nothing driving
 * it. Only reachable since the readiness check became able to fail at all;
 * `await provider.ready` could not.
 */
async function readyOrDestroy(provider: ethers.WebSocketProvider): Promise<void> {
    try {
        await waitUntilReady(provider);
    } catch (err) {
        await provider.destroy();
        throw err;
    }
}

/**
 * Helper: create an ethers.js WebSocket provider + wallet + delegator contract
 * for use in CLI tools that send transactions.
 * Throws if no private key is configured.
 * Callers must call provider.destroy() when finished.
 */
export async function createToolProvider(ctx: IToolContext): Promise<{
    provider: ethers.WebSocketProvider;
    wallet: ethers.Wallet;
    delegator: IDelegatorContract;
}> {
    if (!ctx.privateKey) {
        throw new Error(NO_KEY_MESSAGE);
    }
    const abi = await import('../../abi/VerusDelegator.json');
    const provider = new ethers.WebSocketProvider(ctx.ethNodeUrl);
    await readyOrDestroy(provider);
    const wallet = new ethers.Wallet(ctx.privateKey, provider);
    const delegator = new ethers.Contract(
        ctx.delegatorAddress,
        abi.default,
        wallet,
    ) as IDelegatorContract;
    return { provider, wallet, delegator };
}

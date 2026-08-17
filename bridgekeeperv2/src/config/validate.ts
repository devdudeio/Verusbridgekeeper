/**
 * Config validation, run once at startup.
 *
 * The only check the startup path had was `ethnode` being absent or equal to
 * the placeholder. Everything else reached the library that consumed it and
 * failed there: an empty or malformed `delegatorcontractaddress` surfaced as
 * an ethers address/ENS resolution error, and an `http://` node URL did not
 * fail at construction at all — `new WebSocketProvider('http://...')` accepts
 * it and the failure arrives later from the socket layer. In every case the
 * operator got a library-internal string that never names a conf key.
 *
 * These checks report the field name and the conf path instead, and report
 * all problems at once rather than one per restart.
 *
 * No value is ever included in a message. `ethnode` carries the provider API
 * key for most hosted nodes and `privatekey` is key material (I4), so the
 * messages describe the shape that is wrong, not the input.
 */

import { isAddress } from 'ethers';
import type { IConfFile } from './types';

/**
 * The `ethnode` value written into a fresh config.
 *
 * Exported because the startup path needs to recognise it. It used to be
 * written in getDefaults() and compared in index.ts, hard-coded twice — so
 * editing the placeholder to something friendlier would silently disable the
 * first-run guard and let a fresh install proceed with a nonsense URL.
 */
export const ETHNODE_PLACEHOLDER = 'wss://your-eth-node-url';

/** One thing wrong with the config, named by conf key. */
export interface IConfigProblem {
    field: string;
    message: string;
}

const HEX64 = /^(0x)?[0-9a-fA-F]{64}$/;

/**
 * Check a loaded config for problems that stop the keeper from working.
 *
 * @param config - the parsed conf file
 * @returns every problem found; empty means usable
 */
export function validateConfFile(config: IConfFile): IConfigProblem[] {
    const problems: IConfigProblem[] = [];

    if (!config.ethnode) {
        problems.push({ field: 'ethnode', message: 'is not set' });
    } else if (config.ethnode === ETHNODE_PLACEHOLDER) {
        problems.push({
            field: 'ethnode',
            message: 'is still the placeholder written into a fresh config',
        });
    } else {
        // Scheme only. The rest of the URL is not quoted back: hosted
        // providers put the API key in the path.
        let scheme: string;
        try {
            scheme = new URL(config.ethnode).protocol;
        } catch {
            problems.push({ field: 'ethnode', message: 'is not a valid URL' });
            scheme = '';
        }
        if (scheme && scheme !== 'ws:' && scheme !== 'wss:') {
            problems.push({
                field: 'ethnode',
                message:
                    `must be a websocket URL (ws:// or wss://), not ${scheme}//. ` +
                    'The keeper subscribes to contract events, which needs a socket.',
            });
        }
    }

    if (!config.delegatorcontractaddress) {
        problems.push({ field: 'delegatorcontractaddress', message: 'is not set' });
    } else if (!isAddress(config.delegatorcontractaddress)) {
        problems.push({
            field: 'delegatorcontractaddress',
            message: `is not a valid Ethereum address: ${config.delegatorcontractaddress}`,
        });
    }

    // The keeper can run read-only without a key, so an empty one is not a
    // problem here — the spend policy rejects submissions. A key that is
    // present but the wrong shape is, and it must be described rather than
    // shown.
    if (config.privatekey && !HEX64.test(config.privatekey)) {
        problems.push({
            field: 'privatekey',
            message: 'is not a 32-byte hex value (64 hex characters, 0x prefix optional)',
        });
    }

    const port = Number(config.rpcport);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        problems.push({
            field: 'rpcport',
            message: `must be a port number between 1 and 65535, got ${String(config.rpcport)}`,
        });
    }

    return problems;
}

/** Render problems as one operator-readable message naming the conf file. */
export function formatConfigProblems(problems: IConfigProblem[], confPath: string): string {
    const lines = problems.map((p) => `  - ${p.field} ${p.message}`);
    return (
        `Configuration is not usable (${problems.length} problem` +
        `${problems.length === 1 ? '' : 's'}) in ${confPath}:\n${lines.join('\n')}`
    );
}

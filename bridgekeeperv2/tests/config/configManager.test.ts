/**
 * ConfigManager — trust boundary T4.
 *
 * The file this class writes holds the Ethereum private key and the RPC
 * password. It had no tests.
 *
 * Every test here works in a temporary directory. The real veth.conf is
 * never read (invariant I4).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ConfigManager } from '../../src/config/ConfigManager';
import * as paths from '../../src/config/paths';

describe('ConfigManager file handling', () => {
    let tmpDir: string;
    let confPath: string;

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-conf-'));
        confPath = path.join(tmpDir, 'nested', 'veth.conf');
        vi.spyOn(paths, 'getConfFilePath').mockReturnValue(confPath);
        vi.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('creates the conf file 0600 and its directory 0700', async () => {
        // Default umask would give 0644 in a 0755 directory — world-readable
        // for a file containing a private key.
        await new ConfigManager('VRSCTEST').load();

        expect(fs.statSync(confPath).mode & 0o777).toBe(0o600);
        expect(fs.statSync(path.dirname(confPath)).mode & 0o777).toBe(0o700);
    });

    it('tightens permissions on an existing loose file when rewriting', async () => {
        const cm = new ConfigManager('VRSCTEST');
        await cm.load();
        fs.chmodSync(confPath, 0o644);

        await cm.update({ ethnode: 'wss://example.invalid' });

        expect(fs.statSync(confPath).mode & 0o777).toBe(0o600);
    });

    it('round-trips a value containing an equals sign', async () => {
        // The previous `${key}=${value}` serialiser produced a file that
        // parsed back to something different.
        const cm = new ConfigManager('VRSCTEST');
        await cm.load();
        const tricky = 'wss://host/path?token=abc=def';

        await cm.update({ ethnode: tricky });

        const reloaded = await new ConfigManager('VRSCTEST').load();
        expect(reloaded.ethnode).toBe(tricky);
    });

    it('does not leave a partial file behind when writing', async () => {
        const cm = new ConfigManager('VRSCTEST');
        await cm.load();
        await cm.update({ ethnode: 'wss://example.invalid' });

        const leftovers = fs
            .readdirSync(path.dirname(confPath))
            .filter((f) => f.includes('.tmp'));
        expect(leftovers).toEqual([]);
    });

    it('writes defaults on first run with a placeholder node url', async () => {
        const conf = await new ConfigManager('VRSCTEST').load();

        expect(conf.ethnode).toBe('wss://your-eth-node-url');
        expect(conf.rpcuser).toHaveLength(32);
        expect(conf.rpcpassword).toHaveLength(64);
        expect(conf.privatekey).toBe('');
    });
});

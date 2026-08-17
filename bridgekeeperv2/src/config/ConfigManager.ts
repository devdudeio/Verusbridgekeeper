/**
 * ConfigManager — loads, validates, and persists the veth.conf configuration file.
 * Provides typed access to all bridge configuration values.
 */

import * as fs from 'fs';
import * as path from 'path';
import { randomBytes } from 'crypto';
import { Ticker } from '../types/common';
import { IConfFile } from './types';
import { getConfFilePath, getVerusConfPath } from './paths';
import { ETHNODE_PLACEHOLDER } from './validate';
import * as ini from 'ini';
import { createLogger } from '../utils/logger';

const log = createLogger(undefined, { component: 'config' });

export class ConfigManager {
    private _ticker: Ticker;
    private _config: IConfFile | null = null;
    private _wroteDefaults = false;

    constructor(ticker: Ticker) {
        this._ticker = ticker;
    }

    get ticker(): Ticker {
        return this._ticker;
    }

    /** Path of the conf file this manager reads and writes. */
    get confPath(): string {
        return path.normalize(getConfFilePath(this._ticker));
    }

    /**
     * True when load() found no conf file and wrote a template.
     *
     * The startup path needs this to stop before connecting. It used to
     * detect a fresh install by comparing `ethnode` against the placeholder
     * literal, hard-coded a second time in index.ts — so changing the
     * placeholder would have disabled the guard.
     */
    get isFreshInstall(): boolean {
        return this._wroteDefaults;
    }

    get config(): IConfFile {
        if (!this._config) {
            throw new Error('Config not loaded. Call load() first.');
        }
        return this._config;
    }

    get ethNodeUrl(): string {
        return this.config.ethnode;
    }

    get delegatorAddress(): string {
        return this.config.delegatorcontractaddress;
    }

    get privateKey(): string {
        return this.config.privatekey;
    }

    get rpcPort(): number {
        return parseInt(this.config.rpcport, 10);
    }

    get rpcUserPass(): string {
        return `${this.config.rpcuser}:${this.config.rpcpassword}`;
    }

    get rpcAllowIp(): string {
        return this.config.rpcallowip || '127.0.0.1';
    }

    get noWitnessSubmissions(): boolean {
        return this.config.nowitnesssubmissions === 'true';
    }

    get hasPrivateKey(): boolean {
        return !!this.config.privatekey && this.config.privatekey.length === 64;
    }

    /** Load configuration from the conf file. Creates defaults if missing. */
    async load(): Promise<IConfFile> {
        const confPath = getConfFilePath(this._ticker);
        const confDir = path.dirname(confPath);

        // Ensure directory exists. 0700 because the file inside it holds a
        // private key.
        if (!fs.existsSync(confDir)) {
            fs.mkdirSync(confDir, { recursive: true, mode: 0o700 });
        }

        // Read existing file or create defaults
        let data = '';
        try {
            data = fs.readFileSync(confPath, 'utf8');
        } catch (err: unknown) {
            if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
                throw err;
            }
        }

        if (data.length > 0) {
            log.info('config loaded', { path: confPath });
            const parsed = await this.parseConfFile(data);
            this._config = parsed;
        } else {
            // Write defaults and instruct user to configure
            const defaults = this.getDefaults();
            this.writeConfFile(confPath, defaults);
            this._wroteDefaults = true;
            log.warn('default config created; edit it and restart', {
                path: path.normalize(confPath),
            });
            this._config = defaults;
        }

        return this._config;
    }

    /** Parse a veth.conf-style ini file into typed config */
    private async parseConfFile(data: string): Promise<IConfFile> {
        const config = ini.parse(data);

        return {
            rpcuser: config['rpcuser'] || '',
            rpcpassword: config['rpcpassword'] || '',
            rpcport: config['rpcport'] || (this._ticker === 'VRSCTEST' ? '8002' : '8000'),
            rpchost: config['rpchost'] || '127.0.0.1',
            rpcallowip: config['rpcallowip'] || '127.0.0.1',
            ethnode: config['ethnode'] || '',
            delegatorcontractaddress: config['delegatorcontractaddress'] || '',
            privatekey: config['privatekey'] || '',
            nowitnesssubmissions: config['nowitnesssubmissions'],
        };
    }

    /** Get default config values for a new installation */
    private getDefaults(): IConfFile {
        return {
            rpcuser: randomBytes(16).toString('hex'),
            rpcpassword: randomBytes(32).toString('hex'),
            rpcport: this._ticker === 'VRSCTEST' ? '8002' : '8000',
            rpchost: '127.0.0.1',
            rpcallowip: '127.0.0.1',
            ethnode: ETHNODE_PLACEHOLDER,
            delegatorcontractaddress: '',
            privatekey: '',
        };
    }

    /**
     * Write the conf file.
     *
     * This file holds the Ethereum private key and the RPC password, so it is
     * created 0600 in a 0700 directory. It was previously written with the
     * default umask — 0644 in a 0755 directory on a normal system, i.e.
     * world-readable.
     *
     * Serialisation goes through ini.stringify rather than string
     * concatenation: the hand-rolled `${key}=${value}` produced a corrupt
     * file for any value containing a newline or an equals sign.
     *
     * The write is atomic (temp file plus rename) so an interrupted write
     * cannot truncate an existing config and lose the key.
     */
    private writeConfFile(filePath: string, config: IConfFile): void {
        const dir = path.dirname(filePath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        }

        const defined = Object.fromEntries(
            Object.entries(config).filter(([, value]) => value !== undefined),
        );

        const tmpPath = `${filePath}.${process.pid}.tmp`;
        fs.writeFileSync(tmpPath, ini.stringify(defined), { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmpPath, filePath);

        // rename preserves the temp file's mode, but an existing file being
        // replaced may have had looser permissions; make it explicit.
        fs.chmodSync(filePath, 0o600);
    }

    /** Update specific config values and persist */
    async update(updates: Partial<IConfFile>): Promise<void> {
        if (!this._config) {
            await this.load();
        }

        Object.assign(this._config!, updates);

        const confPath = getConfFilePath(this._ticker);
        this.writeConfFile(confPath, this._config!);
    }

    /** Read the Verus daemon conf to get its RPC credentials */
    async readVerusConf(): Promise<{ rpcuser: string; rpcpassword: string; rpcport: string }> {
        const confPath = getVerusConfPath(this._ticker);
        const data = fs.readFileSync(confPath, 'utf8');

        if (!data.length) {
            throw new Error('No data in Verus conf file');
        }

        const config = ini.parse(data);
        return {
            rpcuser: config['rpcuser'],
            rpcpassword: config['rpcpassword'],
            rpcport: config['rpcport'],
        };
    }
}

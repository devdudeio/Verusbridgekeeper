/**
 * Config validation.
 *
 * These checks exist so a misconfiguration names the conf key that is wrong
 * instead of surfacing as an ethers or ws internal string. The messages are
 * part of the contract: they must name the field and must never quote back
 * key material or a node URL carrying a provider API key.
 */

import { describe, it, expect } from 'vitest';
import {
    validateConfFile,
    formatConfigProblems,
    ETHNODE_PLACEHOLDER,
} from '../../src/config/validate';
import type { IConfFile } from '../../src/config/types';
import { at } from '../helpers';

const VALID: IConfFile = {
    rpcuser: 'user',
    rpcpassword: 'pass',
    rpcport: '8002',
    rpchost: '127.0.0.1',
    rpcallowip: '127.0.0.1',
    ethnode: 'wss://sepolia.example.invalid/v3/abcdef',
    delegatorcontractaddress: '0x85a7dE2278E52327471e174AeeB280cdFdC6A68a',
    privatekey: '0x' + '11'.repeat(32),
};

function fieldsOf(conf: IConfFile): string[] {
    return validateConfFile(conf).map((p) => p.field);
}

describe('validateConfFile', () => {
    it('accepts a usable config', () => {
        expect(validateConfFile(VALID)).toEqual([]);
    });

    it('accepts a config with no private key — read-only is a valid mode', () => {
        expect(validateConfFile({ ...VALID, privatekey: '' })).toEqual([]);
    });

    it('rejects an unset ethnode', () => {
        expect(fieldsOf({ ...VALID, ethnode: '' })).toContain('ethnode');
    });

    it('rejects the placeholder a fresh config is written with', () => {
        expect(fieldsOf({ ...VALID, ethnode: ETHNODE_PLACEHOLDER })).toContain('ethnode');
    });

    it('rejects an http node URL', () => {
        // new WebSocketProvider('http://...') does not throw at construction,
        // so without this the failure arrives much later from the socket
        // layer. The legacy rejected the http scheme at setup
        // (confFile.js:203).
        const problems = validateConfFile({ ...VALID, ethnode: 'http://node.example.invalid' });
        expect(problems.map((p) => p.field)).toContain('ethnode');
        expect(at(problems, 0).message).toMatch(/websocket/i);
    });

    it('accepts ws:// as well as wss://', () => {
        expect(validateConfFile({ ...VALID, ethnode: 'ws://127.0.0.1:8546' })).toEqual([]);
    });

    it('rejects a malformed delegator address before ethers has to', () => {
        expect(fieldsOf({ ...VALID, delegatorcontractaddress: '0xnothex' })).toContain(
            'delegatorcontractaddress',
        );
        expect(fieldsOf({ ...VALID, delegatorcontractaddress: '' })).toContain(
            'delegatorcontractaddress',
        );
    });

    it('rejects a private key of the wrong shape', () => {
        expect(fieldsOf({ ...VALID, privatekey: 'deadbeef' })).toContain('privatekey');
    });

    it('rejects a non-port rpcport', () => {
        expect(fieldsOf({ ...VALID, rpcport: 'notanumber' })).toContain('rpcport');
        expect(fieldsOf({ ...VALID, rpcport: '70000' })).toContain('rpcport');
    });

    it('reports every problem at once, not one per restart', () => {
        const problems = validateConfFile({
            ...VALID,
            ethnode: '',
            delegatorcontractaddress: '',
            rpcport: '0',
        });
        expect(problems.map((p) => p.field).sort()).toEqual([
            'delegatorcontractaddress',
            'ethnode',
            'rpcport',
        ]);
    });

    it('never puts key material or a node URL into a message (I4)', () => {
        const secretKey = '0x' + 'ab'.repeat(31); // wrong length, so it is reported
        const secretUrl = 'http://node.example.invalid/v3/PROJECT-API-KEY';

        const problems = validateConfFile({
            ...VALID,
            privatekey: secretKey,
            ethnode: secretUrl,
        });
        const rendered = formatConfigProblems(problems, '/etc/veth.conf');

        expect(rendered).not.toContain('PROJECT-API-KEY');
        expect(rendered).not.toContain('ab'.repeat(31));
        expect(rendered).not.toContain('node.example.invalid');
        // ...while still naming both fields.
        expect(rendered).toContain('privatekey');
        expect(rendered).toContain('ethnode');
    });
});

describe('formatConfigProblems', () => {
    it('names the conf file the operator has to edit', () => {
        const rendered = formatConfigProblems(
            validateConfFile({ ...VALID, ethnode: '' }),
            '/home/x/.verustest/veth.conf',
        );
        expect(rendered).toContain('/home/x/.verustest/veth.conf');
        expect(rendered).toContain('1 problem');
    });
});

/**
 * Golden vector — notarization signature encoding.
 *
 * The expectation is the signature blob from a setLatestData transaction the
 * deployed Sepolia delegator accepted. The test rebuilds the handler's input
 * from that blob and checks that encodeSignatures reproduces it byte for
 * byte.
 *
 * This is the strongest form of evidence available for this function: not
 * "matches the legacy", but "matches what the contract took".
 */

import { describe, it, expect } from 'vitest';
import { toBase58Check } from 'verus-typescript-primitives';
import { I_ADDR_VERSION } from 'verus-typescript-primitives/dist/constants/vdxf';
import {
    encodeSignatures,
    splitSignature,
} from '../../src/bridge/handlers/SubmitNotarizationHandler';

import chainVectors from './fixtures/real-notarization-sepolia.json';
import { at } from '../helpers';

const ACCEPTED = chainVectors.accepted_signature_blob_hex;

/** Read the i-th 32-byte word of a hex blob. */
function word(blob: string, i: number): string {
    return blob.slice(i * 64, (i + 1) * 64);
}

/** Decode a dynamic array of 32-byte words at a byte offset. */
function readArray(blob: string, byteOffset: number): string[] {
    const head = byteOffset * 2;
    const len = parseInt(blob.slice(head, head + 64), 16);
    return Array.from({ length: len }, (_, i) =>
        blob.slice(head + 64 + i * 64, head + 64 + (i + 1) * 64),
    );
}

describe('golden: encodeSignatures against accepted calldata', () => {
    it('reproduces the signature blob the contract accepted', () => {
        // Recover the five arrays from the accepted blob.
        const offsets = [0, 1, 2, 3, 4].map((i) => parseInt(word(ACCEPTED, i), 16));
        // Read out by index rather than destructuring: under
        // noUncheckedIndexedAccess a destructured element is `T | undefined`,
        // which would push the check into every use below.
        const arrays = offsets.map((o) => readArray(ACCEPTED, o));
        const vs = at(arrays, 0);
        const rs = at(arrays, 1);
        const ss = at(arrays, 2);
        const heights = at(arrays, 3);
        const notaries = at(arrays, 4);

        // Rebuild the handler's input. Notary keys are i-addresses; the
        // handler converts them back to the 20-byte hash internally.
        const signatures: Record<string, { signatures: string[]; blockheight: number }> = {};
        for (let i = 0; i < vs.length; i++) {
            const v = parseInt(at(vs, i), 16);
            const iAddr = toBase58Check(
                Buffer.from(at(notaries, i).slice(24), 'hex'),
                I_ADDR_VERSION,
            );
            signatures[iAddr] = {
                signatures: ['0x' + v.toString(16).padStart(2, '0') + at(rs, i) + at(ss, i)],
                blockheight: parseInt(at(heights, i), 16),
            };
        }

        expect(Object.keys(signatures)).toHaveLength(5);
        expect(encodeSignatures(signatures)).toBe('0x' + ACCEPTED);
    });

    it('emits a head of five array offsets with no wrapper word', () => {
        const encoded = encodeSignatures({
            iCtawpxUiCc2sEupt7Z4u8SDAncGZpgSKm: {
                signatures: ['0x20' + 'aa'.repeat(32) + 'bb'.repeat(32)],
                blockheight: 1,
            },
        }).slice(2);

        // Five parameters, so the first word is the offset of the first array
        // and equals 5 * 32. A leading wrapper offset would make it 0x20.
        expect(parseInt(word(encoded, 0), 16)).toBe(0xa0);
    });

    it('splitSignature reads Verus v-first ordering', () => {
        // Verus compact signatures are v || r || s, not the Ethereum r || s || v.
        const sig = '0x1f' + '11'.repeat(32) + '22'.repeat(32);
        expect(splitSignature(sig)).toEqual({
            v: 0x1f,
            r: '0x' + '11'.repeat(32),
            s: '0x' + '22'.repeat(32),
        });
    });
});

/**
 * Golden vectors — notarization serialization.
 *
 * Unlike the primitive vectors, the expectations here do not come from the
 * legacy JavaScript alone. `real-notarization-sepolia.json` holds the exact
 * bytes of a setLatestData transaction the deployed delegator contract
 * accepted on Sepolia (receipt status 0x1), decoded from its calldata. That
 * makes it ground truth for the wire format rather than a second opinion.
 *
 * At this commit the codec does NOT reproduce that format. The tests below
 * pin the discrepancy exactly so the fix can be verified rather than
 * asserted; they are rewritten into equality assertions by the commit that
 * fixes it.
 */

import { describe, it, expect } from 'vitest';
import { NotarizationCodec } from '../../src/serialization/NotarizationCodec';

import chainVectors from './fixtures/real-notarization-sepolia.json';
import liveNotarization from './fixtures/live-notarization-input.json';

/** Byte length of a hex string, with or without an 0x prefix. */
function byteLen(hex: string): number {
    return (hex.startsWith('0x') ? hex.length - 2 : hex.length) / 2;
}

describe('golden: the format the deployed contract accepts', () => {
    it('records a transaction the contract accepted', () => {
        expect(chainVectors.source.receipt_status).toBe('0x1 (success)');
        expect(chainVectors.source.method).toContain('setLatestData');
        expect(byteLen(chainVectors.accepted_serialized_notarization_hex)).toBe(1108);
    });

    it('the accepted signature blob is a plain 5-parameter ABI encoding', () => {
        // Head is five offset words starting at 0xa0 = 5 * 32. There is no
        // leading wrapper offset, so nothing should be stripped from the front
        // of an ethers-encoded blob.
        const blob = chainVectors.accepted_signature_blob_hex;
        const word = (i: number): string => blob.slice(i * 64, (i + 1) * 64);
        expect(parseInt(word(0), 16)).toBe(0xa0);
        expect([0, 1, 2, 3, 4].map((i) => parseInt(word(i), 16))).toEqual([
            0xa0, 0x160, 0x220, 0x2e0, 0x3a0,
        ]);
    });
});

describe('golden: notarization serialization vs the legacy production output', () => {
    const legacyHex = chainVectors.live_reserialization.legacy_hex;

    it('KNOWN DEFECT: emits one 20-byte map key per currency state and proof root', () => {
        // The same live notarization, taken from verusd, serialized by both
        // implementations. The accepted wire format carries no map keys — the
        // chain vector above parses to an exact 1108/1108 byte fit without
        // them — so the extra bytes here are wrong and setLatestData reverts.
        //
        // This assertion documents the defect. The commit that fixes it
        // replaces the whole block with:
        //     expect(produced).toBe(legacyHex)
        const produced = NotarizationCodec.serialize(
            liveNotarization as unknown as Record<string, unknown>,
        );

        expect(byteLen(legacyHex)).toBe(1159);
        expect(byteLen(produced)).toBe(1239);

        const overhead = byteLen(produced) - byteLen(legacyHex);
        const mapKeys =
            (chainVectors.live_reserialization.input_shape.currencystates ?? 0) +
            (chainVectors.live_reserialization.input_shape.proofroots ?? 0);
        expect(overhead).toBe(mapKeys * 20);
    });

    it('KNOWN DEFECT: diverges from the legacy at the first currency state', () => {
        const produced = NotarizationCodec.serialize(
            liveNotarization as unknown as Record<string, unknown>,
        ).toLowerCase();
        const legacy = legacyHex.toLowerCase();

        let firstDiff = -1;
        for (let i = 0; i < Math.max(produced.length, legacy.length); i += 2) {
            if (produced.slice(i, i + 2) !== legacy.slice(i, i + 2)) {
                firstDiff = i / 2;
                break;
            }
        }
        expect(firstDiff).toBe(chainVectors.live_reserialization.first_divergence_byte);

        // The extra bytes are a currency id where the legacy already has the
        // currency state's version/flags.
        expect(produced.slice(firstDiff * 2, firstDiff * 2 + 40)).toBe(
            'a6ef9ea235635e328124ff3429db9f9e91b64e2d',
        );
    });
});

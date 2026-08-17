/**
 * Golden vectors — notarization serialization.
 *
 * Unlike the primitive vectors, the expectations here do not come from the
 * legacy JavaScript alone. `real-notarization-sepolia.json` holds the exact
 * bytes of a setLatestData transaction the deployed delegator contract
 * accepted on Sepolia (receipt status 0x1), decoded from its calldata. That
 * makes it ground truth for the wire format rather than a second opinion.
 *
 * The codec reproduces that format as of the map-key fix. The equality
 * assertion below is against the legacy's output for a live notarization,
 * which was independently confirmed to agree with the accepted calldata —
 * so it is a check against a real wire format, not against this code's own
 * behaviour.
 *
 * The first two tests assert properties of the fixture itself and cannot
 * fail on a source regression; they document what the recorded bytes mean.
 * The tests under the second describe() are the ones with teeth.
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

    it('serializes a live notarization exactly as the legacy does', () => {
        // A notarization taken straight from verusd (getnotarizationdata),
        // serialized by both implementations. The legacy output agrees with
        // the accepted calldata format above, so equality here means this
        // codec produces bytes the deployed contract accepts.
        //
        // Before the map-key fix this produced 1239 bytes against the
        // legacy's 1159 — 4 x 20, one key per currency state and proof root —
        // diverging at byte 285.
        const produced = NotarizationCodec.serialize(
            liveNotarization as unknown as Record<string, unknown>,
        );

        expect(byteLen(produced)).toBe(byteLen(legacyHex));
        expect(produced.toLowerCase()).toBe(legacyHex.toLowerCase());
    });

    it('emits no map key before a currency state or a proof root', () => {
        const produced = NotarizationCodec.serialize(
            liveNotarization as unknown as Record<string, unknown>,
        ).toLowerCase();

        // At the first currency state the legacy has version/flags (0100 1000);
        // the defect put a 20-byte currency id there instead.
        const at285 = produced.slice(285 * 2, 285 * 2 + 40);
        expect(at285).not.toBe('a6ef9ea235635e328124ff3429db9f9e91b64e2d');
        expect(at285.slice(0, 8)).toBe('01001000');
    });
});

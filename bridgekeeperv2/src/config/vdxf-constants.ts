/**
 * The single place that reaches into verus-typescript-primitives' build
 * output.
 *
 * I_ADDR_VERSION and R_ADDR_VERSION are the base58 version bytes for Verus
 * i-addresses and R-addresses. They are genuinely not re-exported from the
 * package root — verified by running it — so a deep import into
 * `dist/constants/vdxf` is the only way to reach them today. "Use the public
 * API" is not an available fix.
 *
 * What is available is confining the exposure. Four modules imported that
 * path directly, meaning an upstream reorganisation of its build output
 * broke four files, three of which serialize consensus data. Now it breaks
 * one, and this file is the place to vendor the two constants if upstream
 * ever moves them.
 *
 * The dependency is pinned by commit, so the path cannot change underneath a
 * given install; this guards against the change arriving with a deliberate
 * version bump.
 */

import { I_ADDR_VERSION, R_ADDR_VERSION } from 'verus-typescript-primitives/dist/constants/vdxf';

/**
 * Base58 version byte for a Verus i-address (identity). 102.
 * Asserted below so an upstream change is caught at startup rather than in a
 * serialized byte string.
 */
export const I_ADDRESS_VERSION: number = I_ADDR_VERSION;

/** Base58 version byte for a Verus R-address (pubkey hash). 60. */
export const R_ADDRESS_VERSION: number = R_ADDR_VERSION;

// These values are consensus-relevant: they determine the address encoding
// inside notarizations and cross-chain exports. If an upstream change ever
// altered them, every address this keeper produces would be wrong in a way
// that looks like valid base58. Fail at import instead.
if (I_ADDRESS_VERSION !== 102 || R_ADDRESS_VERSION !== 60) {
    throw new Error(
        `Unexpected address version bytes from verus-typescript-primitives: ` +
            `i-address ${I_ADDRESS_VERSION} (expected 102), ` +
            `R-address ${R_ADDRESS_VERSION} (expected 60)`,
    );
}

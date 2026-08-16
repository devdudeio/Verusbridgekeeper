/**
 * GetExportsHandler — characterization test.
 *
 * This file pins what the handler produces TODAY, byte for byte, including
 * the hex `partialtransactionproof`. It is not a statement that the current
 * output is correct: two known consensus defects are still present at the
 * time of writing, and the fixes for them will deliberately change these
 * snapshots.
 *
 * Its purpose is invariant I2: the handler is 871 lines containing the whole
 * live consensus serializer and had no test of any kind, so any restructuring
 * of it was unverifiable. With this in place, a refactor that changes a single
 * byte fails loudly.
 *
 * When a snapshot here changes, that is a claim about the wire format and it
 * belongs in a commit that says so.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { GetExportsHandler } from '../../../src/bridge/handlers/GetExportsHandler';
import { createMockDeps } from './helpers';
import { GETEXPORTS_PARAMS } from '../../fixtures/exportSet';
import type { IHandlerDependencies } from '../../../src/bridge/handlers/types';

describe('GetExportsHandler (characterization)', () => {
    let deps: IHandlerDependencies;
    let handler: GetExportsHandler;

    beforeEach(() => {
        deps = createMockDeps();
        handler = new GetExportsHandler(deps);
    });

    it('pins the complete getexports result', async () => {
        const result = await handler.handle(GETEXPORTS_PARAMS);
        expect(result).toMatchSnapshot();
    });

    it('pins the serialized partialtransactionproof hex', async () => {
        const result = await handler.handle(GETEXPORTS_PARAMS);
        // The proof blob is the consensus-relevant output: serialized ETH
        // storage proof followed by the VDXF-wrapped cross-chain export.
        expect(result[0].partialtransactionproof).toMatchSnapshot();
    });

    it('pins the exportinfo the daemon receives', async () => {
        const result = await handler.handle(GETEXPORTS_PARAMS);
        expect(result[0].exportinfo).toMatchSnapshot();
    });

    it('pins the outbound transfer list', async () => {
        const result = await handler.handle(GETEXPORTS_PARAMS);
        expect(result[0].transfers).toMatchSnapshot();
    });

    it('requests the storage proof for the export start height at the range end block', async () => {
        await handler.handle(GETEXPORTS_PARAMS);
        const send = deps.provider.getProvider().send as unknown as {
            mock: { calls: unknown[][] };
        };
        expect(send.mock.calls[0][0]).toBe('eth_getProof');
        // [address, [storageKey], blockTag] — the storage key is derived from
        // the export index, so it is pinned here as well.
        expect(send.mock.calls[0][1]).toMatchSnapshot();
    });

    it('rejects a chainname that is not the configured Verus system id', async () => {
        await expect(handler.handle(['iNotTheRightChain', 1000, 1010])).rejects.toThrow(
            /i-Address not/,
        );
    });

    it('rejects a params array shorter than three entries', async () => {
        await expect(handler.handle(['iJhCezBExJHvtyH3fGhNnt2NhU4Ztkf2yq'])).rejects.toThrow(
            /requires/,
        );
    });
});

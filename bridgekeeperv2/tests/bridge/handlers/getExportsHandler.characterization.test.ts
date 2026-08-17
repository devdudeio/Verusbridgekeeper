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
import { at, callArg } from '../../helpers';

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
        expect(at(result, 0).partialtransactionproof).toMatchSnapshot();
    });

    it('pins the exportinfo the daemon receives', async () => {
        const result = await handler.handle(GETEXPORTS_PARAMS);
        expect(at(result, 0).exportinfo).toMatchSnapshot();
    });

    it('pins the outbound transfer list', async () => {
        const result = await handler.handle(GETEXPORTS_PARAMS);
        expect(at(result, 0).transfers).toMatchSnapshot();
    });

    it('requests the storage proof for the export start height at the range end block', async () => {
        await handler.handle(GETEXPORTS_PARAMS);
        const getStorageProof = deps.provider.getStorageProof as unknown as {
            mock: { calls: unknown[][] };
        };
        // (address, mappingKey, slot, blockHeight): the export start height
        // keyed into the readyExports mapping at slot 0, proved at the end of
        // the requested range.
        expect(getStorageProof.mock.calls[0]).toEqual([
            '0xcaa98a4ec79dac8a06cb3bfdcf5351b6576d939f',
            1000,
            0,
            1010,
        ]);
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

    it('rejects a non-integer height rather than silently using it', async () => {
        // "abc" used to flow into blockHeight.toString(16) unchecked.
        await expect(
            handler.handle(['iJhCezBExJHvtyH3fGhNnt2NhU4Ztkf2yq', 'abc', 1010]),
        ).rejects.toThrow(/heightstart must be a number/);
    });

    it('accepts a numeric string height and uses its numeric value', async () => {
        // A daemon sending "1000" must select block 0x3e8, not 0x1000.
        const result = await handler.handle(['iJhCezBExJHvtyH3fGhNnt2NhU4Ztkf2yq', '1000', '1010']);
        expect(result).toHaveLength(1);

        const getStorageProof = deps.provider.getStorageProof as unknown as {
            mock: { calls: unknown[][] };
        };
        // 1000 and 1010 as numbers, not the strings that were passed in.
        expect(callArg(getStorageProof, 0, 1)).toBe(1000);
        expect(callArg(getStorageProof, 0, 3)).toBe(1010);
    });

    it('rejects a range whose end is below its start', async () => {
        await expect(
            handler.handle(['iJhCezBExJHvtyH3fGhNnt2NhU4Ztkf2yq', 1010, 1000]),
        ).rejects.toThrow(/must not be below/);
    });
});

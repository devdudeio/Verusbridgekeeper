/**
 * getbestproofroot response shape.
 *
 * The expected shape is not a design choice — it is what the Verus daemon
 * reads. Captured from the legacy keeper running on VRSCTEST/Sepolia on
 * 2026-08-17:
 *
 *   {"result":{"bestindex":-1,"validindexes":[],
 *              "latestproofroot":{...},"laststableproofroot":{...}}}
 *
 * bestindex and validindexes are top-level siblings of the proof roots.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { GetBestProofRootHandler } from '../../../src/bridge/handlers/GetBestProofRootHandler';
import { createMockDeps } from './helpers';
import type { IHandlerDependencies } from '../../../src/bridge/handlers/types';

describe('GetBestProofRootHandler response shape', () => {
    let deps: IHandlerDependencies;
    let handler: GetBestProofRootHandler;

    beforeEach(() => {
        deps = createMockDeps();
        handler = new GetBestProofRootHandler(deps);
    });

    it('returns bestindex and validindexes at the top level', async () => {
        const result = await handler.handle([{ proofroots: [] }]);

        // The daemon reads result.bestindex. Nesting these inside a
        // `proofroots` array — as this handler used to — makes them
        // undefined to the caller.
        expect(result).toHaveProperty('bestindex');
        expect(result).toHaveProperty('validindexes');
        expect(result).toHaveProperty('latestproofroot');
        expect(result).toHaveProperty('laststableproofroot');
        expect(result).not.toHaveProperty('proofroots');
    });

    it('reports bestindex -1 when no candidate is valid', async () => {
        const result = await handler.handle([{ proofroots: [] }]);
        expect(result.bestindex).toBe(-1);
        expect(result.validindexes).toEqual([]);
    });

    it('does not invent fields the legacy never returns', async () => {
        const result = await handler.handle([{ proofroots: [] }]);
        expect(Object.keys(result).sort()).toEqual([
            'bestindex',
            'laststableproofroot',
            'latestproofroot',
            'validindexes',
        ]);
    });

    it('requires a params array', async () => {
        await expect(handler.handle([])).rejects.toThrow(/requires/);
    });

    it('does not report a provider failure as an invalid proof root', async () => {
        // Returning false told the daemon "this candidate is invalid" when
        // the truth was "the node did not answer", so a provider hiccup could
        // make every candidate look invalid.
        const ethProvider = deps.provider.getProvider() as unknown as {
            getBlock: { mockRejectedValue: (e: Error) => void };
        };
        ethProvider.getBlock.mockRejectedValue(new Error('connection lost'));

        await expect(
            handler.handle([
                {
                    proofroots: [
                        {
                            // Must pass the cheap field checks to reach the
                            // block fetch this test is about.
                            version: 1,
                            type: 2,
                            systemid: 'iCtawpxUiCc2sEupt7Z4u8SDAncGZpgSKm',
                            height: 7_000_000,
                            stateroot: 'ab'.repeat(32),
                            blockhash: 'cd'.repeat(32),
                            power: '0',
                        },
                    ],
                },
            ]),
        ).rejects.toThrow(/could not read block/);
    });

    it('errors rather than inventing a shape when no block is available', async () => {
        // The legacy answers {result:{error:true}} here
        // (ethInteractor.js:1015). Returning bestindex -1 would be
        // indistinguishable from "no candidate was valid", and a null
        // latestproofroot is a value the legacy never emits.
        (deps.provider.getBlock as unknown as { mockResolvedValue: (v: unknown) => void })
            .mockResolvedValue(null);

        await expect(handler.handle([{ proofroots: [] }])).rejects.toThrow(/No latest block/);
    });
});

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
        (
            deps.provider.getBlockWithTransaction as unknown as {
                mockRejectedValue: (e: Error) => void;
            }
        ).mockRejectedValue(new Error('connection lost'));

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

    it('accepts roots between fork 1 and fork 3 without checking the gas price', async () => {
        // Parity with the production keeper (G1a-010). The legacy's check2
        // rule for [FH2, FH3) is unreachable — its assignment sits in the
        // `else` of `if (!check1)`, so it is only evaluated when
        // height < FH1 <= FH2 — and heights in that window fall through to
        // its accept-everything branch. The rewrite had made the rule live,
        // so it would have rejected a root every other notary accepts.
        //
        // Height 10_100_000 is inside testnet [10_000_052, 10_180_885).
        // The mocked block yields a local gas price of 120.00000000; the
        // proposed 0.50000000 satisfies neither half of the check2 rule.
        const result = (await handler.handle([
            {
                proofroots: [
                    {
                        version: 1,
                        type: 2,
                        systemid: 'iCtawpxUiCc2sEupt7Z4u8SDAncGZpgSKm',
                        height: 10_100_000,
                        stateroot: 'ab'.repeat(32),
                        blockhash: 'cd'.repeat(32),
                        power: '0',
                        gasprice: '0.50000000',
                    },
                ],
            },
        ])) as { bestindex: number; validindexes: number[] };

        expect(result.validindexes).toEqual([0]);
        expect(result.bestindex).toBe(0);
    });

    it('errors rather than inventing a shape when no block is available', async () => {
        // The legacy answers {result:{error:true}} here
        // (ethInteractor.js:1015). Returning bestindex -1 would be
        // indistinguishable from "no candidate was valid", and a null
        // latestproofroot is a value the legacy never emits.
        (
            deps.provider.getBlock as unknown as { mockResolvedValue: (v: unknown) => void }
        ).mockResolvedValue(null);

        await expect(handler.handle([{ proofroots: [] }])).rejects.toThrow(/No latest block/);
    });
});

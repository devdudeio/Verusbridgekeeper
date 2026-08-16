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
});

/**
 * getlastimportfrom: which import is asked about.
 *
 * The legacy reads the last import txid from the contract on one specific
 * deployment and uses a fixed key everywhere else (ethInteractor.js:1706).
 * v2 always used the fixed key, so on that deployment it queried a different
 * import than the daemon was asking about.
 */

import { describe, it, expect } from 'vitest';
import { GetLastImportFromHandler } from '../../../src/bridge/handlers/GetLastImportFromHandler';
import { createMockDeps } from './helpers';
import { callArg } from '../../helpers';

const FIXED_KEY = '0x00000000000000000000000037256eef64a0bf17344bcb0cbfcde4bea6746347';
const SPECIAL = '0x85a7dE2278E52327471e174AeeB280cdFdC6A68a';

function delegatorOf(deps: ReturnType<typeof createMockDeps>) {
    return deps.contracts.getDelegatorReadOnly() as unknown as {
        lastImportInfo: { mock: { calls: unknown[][] } };
        getAddress: { mockResolvedValue: (v: string) => void };
        lastTxIdImport: { mockResolvedValue: (v: string) => void };
    };
}

describe('GetLastImportFromHandler txid selection', () => {
    it('uses the fixed key on an ordinary deployment', async () => {
        const deps = createMockDeps();
        await new GetLastImportFromHandler(deps).handle([]);
        expect(callArg(delegatorOf(deps).lastImportInfo, 0, 0)).toBe(FIXED_KEY);
    });

    it('reads the txid from the contract on the deployment that needs it', async () => {
        const deps = createMockDeps();
        const delegator = delegatorOf(deps);
        delegator.getAddress.mockResolvedValue(SPECIAL);
        delegator.lastTxIdImport.mockResolvedValue('0x' + 'ab'.repeat(32));

        await new GetLastImportFromHandler(deps).handle([]);

        expect(callArg(delegator.lastImportInfo, 0, 0)).toBe('0x' + 'ab'.repeat(32));
    });
});

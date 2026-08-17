/**
 * Operator spend inhibitors.
 *
 * These are the brakes an operator uses to stop a keeper submitting
 * transactions without stopping it serving reads. v1 enforced them; v2
 * parsed them and spent anyway.
 *
 * The asymmetry is deliberate and matches the legacy:
 *   nowitnesssubmissions  blocks imports AND notarizations (ethInteractor.js:1508, :1587)
 *   --no-imports          blocks imports only              (ethInteractor.js:1508)
 */

import { describe, it, expect, vi } from 'vitest';
import { SubmitImportsHandler } from '../../../src/bridge/handlers/SubmitImportsHandler';
import { SubmitNotarizationHandler } from '../../../src/bridge/handlers/SubmitNotarizationHandler';
import { createMockDeps } from './helpers';

const IMPORT_PARAMS = [{ txid: '0x' + '11'.repeat(32), exports: [] }];
const NOTARIZATION_PARAMS = [
    {},
    { evidence: { chainobjects: [] }, output: { txid: '0x' + '22'.repeat(32), voutnum: 0 } },
];

describe('spend policy', () => {
    it('blocks imports when --no-imports is set', async () => {
        const deps = createMockDeps({
            policy: { importsDisabled: true, submissionsDisabled: false },
        });
        const result = await new SubmitImportsHandler(deps).handle(IMPORT_PARAMS);

        expect(result).toMatchObject({ error: true });
        expect(result.message).toMatch(/--no-imports/);
        // Nothing was signed or sent.
        expect(deps.txSender.sendContractTransaction).not.toHaveBeenCalled();
    });

    it('blocks imports when nowitnesssubmissions is set', async () => {
        const deps = createMockDeps({
            policy: { importsDisabled: false, submissionsDisabled: true },
        });
        const result = await new SubmitImportsHandler(deps).handle(IMPORT_PARAMS);

        expect(result).toMatchObject({ error: true });
        expect(result.message).toMatch(/nowitnesssubmissions/);
        expect(deps.txSender.sendContractTransaction).not.toHaveBeenCalled();
    });

    it('blocks notarizations when nowitnesssubmissions is set', async () => {
        const deps = createMockDeps({
            policy: { importsDisabled: false, submissionsDisabled: true },
        });
        const result = (await new SubmitNotarizationHandler(deps).handle(
            NOTARIZATION_PARAMS,
        )) as Record<string, unknown>;

        expect(result['error']).toBe(true);
        expect(String(result['message'])).toMatch(/nowitnesssubmissions/);
        expect(deps.txSender.sendContractTransaction).not.toHaveBeenCalled();
    });

    it('does NOT block notarizations for --no-imports alone', async () => {
        // Matching the legacy: --no-imports gates the import path only.
        const deps = createMockDeps({
            policy: { importsDisabled: true, submissionsDisabled: false },
        });
        vi.spyOn(console, 'error').mockImplementation(() => {});

        // The brake is not applied, so the handler proceeds past it. Assert
        // that directly rather than depending on the incidental text of
        // whatever error the malformed payload happens to produce next.
        let message = '';
        try {
            const r = (await new SubmitNotarizationHandler(deps).handle(
                NOTARIZATION_PARAMS,
            )) as Record<string, unknown>;
            message = String(r['message'] ?? '');
        } catch (err) {
            message = err instanceof Error ? err.message : String(err);
        }

        expect(message).not.toMatch(/disabled/i);
    });

    it('skips submitting an import while one is already in the mempool', async () => {
        // Giving every send its own nonce removed the accidental de-duplication
        // that used to happen when a retry reused a nonce and replaced the
        // original. Without this guard a daemon retry becomes a second live
        // transaction that mines and reverts.
        const deps = createMockDeps();
        (
            deps.provider.hasPendingTransactionTo as unknown as {
                mockResolvedValue: (v: boolean) => void;
            }
        ).mockResolvedValue(true);

        const result = await new SubmitImportsHandler(deps).handle(IMPORT_PARAMS);

        expect(result).toMatchObject({ error: true });
        expect(result.message).toMatch(/already pending/);
        expect(deps.txSender.sendContractTransaction).not.toHaveBeenCalled();
    });

    it('skips submitting a notarization while one is already in the mempool', async () => {
        const deps = createMockDeps();
        (
            deps.provider.hasPendingTransactionTo as unknown as {
                mockResolvedValue: (v: boolean) => void;
            }
        ).mockResolvedValue(true);

        const params = [
            { version: 1, proposer: { type: 4, address: 'iKjrTCwoPFRk44fAi2nYNbPG16ZUQjv1NB' } },
            {
                evidence: {
                    chainobjects: [
                        {
                            vdxftype: 'iP1QT5ee7EP63WSrfjiMFc1dVJVSAy85cT',
                            value: {
                                signatures: {
                                    iKjrTCwoPFRk44fAi2nYNbPG16ZUQjv1NB: {
                                        signatures: ['0x20' + 'aa'.repeat(32) + 'bb'.repeat(32)],
                                        blockheight: 1,
                                    },
                                },
                            },
                        },
                    ],
                },
                output: { txid: '0x' + '22'.repeat(32), voutnum: 0 },
            },
        ];

        const result = (await new SubmitNotarizationHandler(deps).handle(params)) as Record<
            string,
            unknown
        >;

        expect(String(result['message'])).toMatch(/already pending/);
        expect(deps.txSender.sendContractTransaction).not.toHaveBeenCalled();
    });

    it('permits spending when neither switch is set', async () => {
        const deps = createMockDeps();
        const result = await new SubmitImportsHandler(deps).handle(IMPORT_PARAMS);
        expect(String((result as { message?: string }).message ?? '')).not.toMatch(/disabled/);
    });
});

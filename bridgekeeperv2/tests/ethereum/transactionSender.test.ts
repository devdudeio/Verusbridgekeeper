/**
 * TransactionSender — nonce allocation, gas policy, receipt handling.
 *
 * This class signs and broadcasts. It had no tests, and its own header
 * advertised nonce management that did not exist.
 */

import { describe, it, expect, vi } from 'vitest';
import { TransactionSender } from '../../src/ethereum/TransactionSender';
import { at } from '../helpers';

function makeProvider(opts: { pendingNonce?: number } = {}) {
    const getTransactionCount = vi.fn(async () => opts.pendingNonce ?? 7);
    const wallet = {
        address: '0xabc0000000000000000000000000000000000001',
        sendTransaction: vi.fn(),
    };
    return {
        provider: {
            getWallet: () => wallet,
            getProvider: () => ({ getTransactionCount, getFeeData: vi.fn(), getBalance: vi.fn() }),
            txConfirmTimeoutMs: 1_000,
        },
        wallet,
        getTransactionCount,
    };
}

/** A contract whose method records the overrides it was called with. */
function makeContract(receipt: unknown, sent: Array<Record<string, unknown>> = []) {
    const method = Object.assign(
        vi.fn(async (..._args: unknown[]) => {
            sent.push(_args[_args.length - 1] as Record<string, unknown>);
            return {
                hash: '0xdeadbeef',
                wait: vi.fn(async () => receipt),
            };
        }),
        { estimateGas: vi.fn(async () => 100_000n) },
    );
    return { setLatestData: method } as never;
}

const goodReceipt = { hash: '0xdeadbeef', blockNumber: 42, gasUsed: 50_000n, status: 1 };

describe('TransactionSender', () => {
    it('attaches a nonce taken from the pending count', async () => {
        const { provider, getTransactionCount } = makeProvider({ pendingNonce: 7 });
        const sent: Array<Record<string, unknown>> = [];
        const sender = new TransactionSender(provider as never);
        vi.spyOn(console, 'log').mockImplementation(() => {});

        await sender.sendContractTransaction(makeContract(goodReceipt, sent), 'setLatestData', [1]);

        expect(getTransactionCount).toHaveBeenCalledWith(expect.any(String), 'pending');
        expect(at(sent, 0)['nonce']).toBe(7);
    });

    it('does not reuse a nonce across concurrent sends', async () => {
        // The RPC layer releases its queue when a handler times out, so two
        // submissions really can overlap. Two transactions with the same
        // nonce means one silently replaces the other.
        const { provider } = makeProvider({ pendingNonce: 3 });
        const sent: Array<Record<string, unknown>> = [];
        const contract = makeContract(goodReceipt, sent);
        const sender = new TransactionSender(provider as never);
        vi.spyOn(console, 'log').mockImplementation(() => {});

        await Promise.all([
            sender.sendContractTransaction(contract, 'setLatestData', [1]),
            sender.sendContractTransaction(contract, 'setLatestData', [2]),
            sender.sendContractTransaction(contract, 'setLatestData', [3]),
        ]);

        expect(sent.map((o) => o['nonce'])).toEqual([3, 4, 5]);
    });

    it('serialises broadcast so two sends cannot interleave nonce allocation', async () => {
        // The previous tests passed even with the chain deleted, because the
        // local counter alone happens to be enough when allocateNonce has a
        // single await. This one blocks *inside* the contract call, so
        // without the chain the second send allocates before the first has
        // broadcast.
        const { provider } = makeProvider({ pendingNonce: 1 });
        const order: string[] = [];
        let releaseFirst: (() => void) | null = null;

        const method = Object.assign(
            vi.fn(async (...args: unknown[]) => {
                const nonce = (args[args.length - 1] as { nonce: number }).nonce;
                order.push(`broadcast:${nonce}`);
                if (!releaseFirst) {
                    await new Promise<void>((r) => {
                        releaseFirst = r;
                    });
                }
                return { hash: '0xaa', wait: vi.fn(async () => goodReceipt) };
            }),
            { estimateGas: vi.fn(async () => 100_000n) },
        );
        const contract = { setLatestData: method } as never;
        const sender = new TransactionSender(provider as never);
        vi.spyOn(console, 'log').mockImplementation(() => {});

        const first = sender.sendContractTransaction(contract, 'setLatestData', [1]);
        await new Promise((r) => setTimeout(r, 10));
        const second = sender.sendContractTransaction(contract, 'setLatestData', [2]);
        await new Promise((r) => setTimeout(r, 10));

        // The second must not have broadcast while the first is still inside
        // the contract call.
        expect(order).toEqual(['broadcast:1']);

        releaseFirst!();
        await Promise.all([first, second]);
        expect(order).toEqual(['broadcast:1', 'broadcast:2']);
    });

    it('does not hold the chain while waiting for a receipt', async () => {
        // tx.wait uses txConfirmTimeoutMs (120 s in production) against a 15 s
        // RPC timeout. Holding the chain across the wait would queue later
        // submissions behind a confirmation whose caller has already gone,
        // then broadcast them minutes later.
        const { provider } = makeProvider({ pendingNonce: 1 });
        let releaseWait: (() => void) | null = null;
        const order: string[] = [];

        const method = Object.assign(
            vi.fn(async (...args: unknown[]) => {
                const nonce = (args[args.length - 1] as { nonce: number }).nonce;
                order.push(`broadcast:${nonce}`);
                return {
                    hash: '0xaa',
                    wait: vi.fn(
                        async () =>
                            new Promise((resolve) => {
                                if (!releaseWait) releaseWait = () => resolve(goodReceipt);
                                else resolve(goodReceipt);
                            }),
                    ),
                };
            }),
            { estimateGas: vi.fn(async () => 100_000n) },
        );
        const contract = { setLatestData: method } as never;
        const sender = new TransactionSender(provider as never);
        vi.spyOn(console, 'log').mockImplementation(() => {});

        const first = sender.sendContractTransaction(contract, 'setLatestData', [1]);
        await new Promise((r) => setTimeout(r, 10));
        const second = sender.sendContractTransaction(contract, 'setLatestData', [2]);
        await new Promise((r) => setTimeout(r, 10));

        // The first is still awaiting its receipt, yet the second broadcast.
        expect(order).toEqual(['broadcast:1', 'broadcast:2']);

        releaseWait!();
        await Promise.all([first, second]);
    });

    it('estimates gas with the overrides applied', async () => {
        const { provider } = makeProvider();
        const sent: Array<Record<string, unknown>> = [];
        const contract = makeContract(goodReceipt, sent);
        const sender = new TransactionSender(provider as never);
        vi.spyOn(console, 'log').mockImplementation(() => {});

        await sender.sendContractTransaction(contract, 'setLatestData', [1], { value: 5n });

        const methods = contract as unknown as Record<
            string,
            { estimateGas: ReturnType<typeof vi.fn> }
        >;
        const est = at([methods['setLatestData']], 0).estimateGas;
        expect(est).toHaveBeenCalledWith(1, { value: 5n });
    });

    it('applies the estimate plus a buffer when no gasLimit is given', async () => {
        const { provider } = makeProvider();
        const sent: Array<Record<string, unknown>> = [];
        const sender = new TransactionSender(provider as never);
        vi.spyOn(console, 'log').mockImplementation(() => {});

        await sender.sendContractTransaction(makeContract(goodReceipt, sent), 'setLatestData', [1]);

        expect(at(sent, 0)['gasLimit']).toBe(120_000n); // 100k + 20%
    });

    it('lets an explicit gasLimit win without erasing it by spread order', async () => {
        // `{ gasLimit, ...overrides }` previously let a caller's overrides
        // object silently replace the computed limit — including with
        // undefined.
        const { provider } = makeProvider();
        const sent: Array<Record<string, unknown>> = [];
        const sender = new TransactionSender(provider as never);
        vi.spyOn(console, 'log').mockImplementation(() => {});

        await sender.sendContractTransaction(
            makeContract(goodReceipt, sent),
            'setLatestData',
            [1],
            { gasLimit: 999n },
        );

        expect(at(sent, 0)['gasLimit']).toBe(999n);
    });

    it('treats a reverted transaction as a failure', async () => {
        // The receipt's status was previously copied into the result and
        // never compared, so a revert looked exactly like success.
        const { provider } = makeProvider();
        const reverted = { ...goodReceipt, status: 0 };
        const sender = new TransactionSender(provider as never);
        vi.spyOn(console, 'log').mockImplementation(() => {});

        await expect(
            sender.sendContractTransaction(makeContract(reverted), 'setLatestData', [1]),
        ).rejects.toThrow(/reverted/);
    });

    it('reports an unconfirmed transaction instead of dereferencing null', async () => {
        const { provider } = makeProvider();
        const sender = new TransactionSender(provider as never);
        vi.spyOn(console, 'log').mockImplementation(() => {});

        await expect(
            sender.sendContractTransaction(makeContract(null), 'setLatestData', [1]),
        ).rejects.toThrow(/not confirmed within .* may still be pending/);
    });

    it('does not reuse the nonce of a transaction that was broadcast but not confirmed', async () => {
        // Broadcast succeeded, the receipt never arrived. That transaction is
        // in the mempool holding nonce 3, so the next send must take 4 —
        // reusing 3 would replace a live transaction.
        const { provider } = makeProvider({ pendingNonce: 3 });
        const sent: Array<Record<string, unknown>> = [];
        const sender = new TransactionSender(provider as never);
        vi.spyOn(console, 'log').mockImplementation(() => {});

        await expect(
            sender.sendContractTransaction(makeContract(null), 'setLatestData', [1]),
        ).rejects.toThrow(/not confirmed/);

        await sender.sendContractTransaction(makeContract(goodReceipt, sent), 'setLatestData', [2]);

        expect(at(sent, 0)['nonce']).toBe(4);
    });

    it('resynchronises from the chain when the broadcast itself fails', async () => {
        // Nothing reached the mempool, so the local counter is untrustworthy
        // and the next send re-reads the pending count.
        const { provider, getTransactionCount } = makeProvider({ pendingNonce: 3 });
        const sent: Array<Record<string, unknown>> = [];
        const failing = Object.assign(
            vi.fn(async () => {
                throw new Error('broadcast refused');
            }),
            { estimateGas: vi.fn(async () => 100_000n) },
        );
        const sender = new TransactionSender(provider as never);
        vi.spyOn(console, 'log').mockImplementation(() => {});

        await expect(
            sender.sendContractTransaction(
                { setLatestData: failing } as never,
                'setLatestData',
                [1],
            ),
        ).rejects.toThrow(/broadcast refused/);

        await sender.sendContractTransaction(makeContract(goodReceipt, sent), 'setLatestData', [2]);

        expect(getTransactionCount).toHaveBeenCalledTimes(2);
        expect(at(sent, 0)['nonce']).toBe(3);
    });
});

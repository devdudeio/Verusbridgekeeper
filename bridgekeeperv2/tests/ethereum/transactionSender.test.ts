/**
 * TransactionSender — nonce allocation, gas policy, receipt handling.
 *
 * This class signs and broadcasts. It had no tests, and its own header
 * advertised nonce management that did not exist.
 */

import { describe, it, expect, vi } from 'vitest';
import { TransactionSender } from '../../src/ethereum/TransactionSender';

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
        expect(sent[0].nonce).toBe(7);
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

        expect(sent.map((o) => o.nonce)).toEqual([3, 4, 5]);
    });

    it('estimates gas with the overrides applied', async () => {
        const { provider } = makeProvider();
        const sent: Array<Record<string, unknown>> = [];
        const contract = makeContract(goodReceipt, sent);
        const sender = new TransactionSender(provider as never);
        vi.spyOn(console, 'log').mockImplementation(() => {});

        await sender.sendContractTransaction(contract, 'setLatestData', [1], { value: 5n });

        const est = (contract as unknown as Record<string, { estimateGas: ReturnType<typeof vi.fn> }>)
            .setLatestData.estimateGas;
        expect(est).toHaveBeenCalledWith(1, { value: 5n });
    });

    it('applies the estimate plus a buffer when no gasLimit is given', async () => {
        const { provider } = makeProvider();
        const sent: Array<Record<string, unknown>> = [];
        const sender = new TransactionSender(provider as never);
        vi.spyOn(console, 'log').mockImplementation(() => {});

        await sender.sendContractTransaction(makeContract(goodReceipt, sent), 'setLatestData', [1]);

        expect(sent[0].gasLimit).toBe(120_000n); // 100k + 20%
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

        expect(sent[0].gasLimit).toBe(999n);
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

    it('resynchronises the nonce after a failed send', async () => {
        const { provider, getTransactionCount } = makeProvider({ pendingNonce: 3 });
        const sent: Array<Record<string, unknown>> = [];
        const sender = new TransactionSender(provider as never);
        vi.spyOn(console, 'log').mockImplementation(() => {});

        await expect(
            sender.sendContractTransaction(makeContract(null), 'setLatestData', [1]),
        ).rejects.toThrow();

        await sender.sendContractTransaction(makeContract(goodReceipt, sent), 'setLatestData', [2]);

        // Re-read from the chain rather than continuing from a guess.
        expect(getTransactionCount).toHaveBeenCalledTimes(2);
        expect(sent[0].nonce).toBe(3);
    });
});

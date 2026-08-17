/**
 * TransactionSender — gas estimation, nonce management, transaction submission.
 * Uses ethers' built-in tx.wait(confirms, timeout) for confirmation timeouts.
 * Replaces the scattered tx logic in ethInteractor.js.
 */

import { ethers } from 'ethers';
import { EthereumProvider } from './EthereumProvider';
import { ITransactionResult } from './types';
import { createLogger } from '../utils/logger';

const log = createLogger(undefined, { component: 'tx' });

export class TransactionSender {
    private provider: EthereumProvider;

    /**
     * Next nonce to use, tracked locally so two submissions cannot claim the
     * same one. Null means "resynchronise from the chain on the next send".
     */
    private nextNonce: number | null = null;

    /** Tail of the submission chain; every send links onto it. */
    private sendChain: Promise<unknown> = Promise.resolve();

    constructor(provider: EthereumProvider) {
        this.provider = provider;
    }

    /**
     * Serialise nonce allocation and broadcast — and nothing else.
     *
     * Those two steps have to be atomic with respect to each other: the RPC
     * layer releases its queue when a handler exceeds its timeout, so two
     * submissions really can overlap, and two transactions sent with the same
     * nonce means one silently replaces the other.
     *
     * Waiting for the receipt must NOT be inside this chain. tx.wait uses
     * txConfirmTimeoutMs (120 s by default) against an RPC handler timeout of
     * 15 s, so holding the chain across the wait would queue later
     * submissions behind a confirmation whose caller has already given up —
     * and then broadcast them minutes later, unabortably.
     */
    private enqueue<T>(fn: () => Promise<T>): Promise<T> {
        const result = this.sendChain.then(fn, fn);
        // Keep the chain alive regardless of this send's outcome.
        this.sendChain = result.then(
            () => undefined,
            () => undefined,
        );
        return result;
    }

    /**
     * Allocate the next nonce, resynchronising from the chain when the local
     * value is unset or has fallen behind (e.g. a transaction was sent from
     * this key elsewhere).
     */
    private async allocateNonce(): Promise<number> {
        const wallet = this.provider.getWallet();
        const pending = await this.provider
            .getProvider()
            .getTransactionCount(wallet.address, 'pending');

        if (this.nextNonce === null || pending > this.nextNonce) {
            this.nextNonce = pending;
        }
        return this.nextNonce++;
    }

    /**
     * Send a contract transaction with gas estimation and receipt waiting.
     * Uses ethers' native tx.wait(confirms, timeout) to avoid indefinite hangs
     * when waiting for confirmation.
     */
    async sendContractTransaction(
        contract: ethers.Contract,
        method: string,
        args: unknown[],
        overrides?: ethers.Overrides,
    ): Promise<ITransactionResult> {
        // The one place a contract method is reached by a name only known at
        // runtime. ethers builds these from the ABI, so a name that is not in
        // it yields undefined and fails as "not a function" several frames
        // later; say which method, here.
        const call = contract[method];
        if (!call) {
            throw new Error(`Contract has no method '${method}'`);
        }

        const { tx, nonce } = await this.enqueue(async () => {
            // Estimate with the overrides applied; estimating without them
            // ignores `value`, which can change the gas an execution needs.
            const gasEstimate = await call.estimateGas(...args, overrides ?? {});

            // An explicit gasLimit from the caller wins; otherwise use the
            // estimate plus 20%. Previously `{ gasLimit, ...overrides }` let a
            // spread silently erase the computed limit, including when the
            // caller passed gasLimit: undefined.
            const gasLimit = overrides?.gasLimit ?? (gasEstimate * 120n) / 100n;
            const allocated = await this.allocateNonce();

            try {
                const sent = (await call(...args, {
                    ...overrides,
                    gasLimit,
                    nonce: allocated,
                })) as ethers.TransactionResponse;

                log.info('transaction sent', {
                    method,
                    hash: sent.hash,
                    nonce: allocated,
                    gasLimit,
                });
                return { tx: sent, nonce: allocated };
            } catch (err) {
                // The nonce may or may not have been consumed; resynchronise
                // from the chain rather than guessing. getTransactionCount
                // counts pending, so this cannot hand out a nonce that was
                // already broadcast.
                this.nextNonce = null;
                throw err;
            }
        });

        // Outside the chain: the next submission may proceed while this one
        // waits for its receipt.
        return this.confirm(tx, method, nonce);
    }

    /** Send raw ETH to an address */
    async sendEth(to: string, valueWei: bigint): Promise<ITransactionResult> {
        const { tx, nonce } = await this.enqueue(async () => {
            const wallet = this.provider.getWallet();
            const allocated = await this.allocateNonce();

            try {
                const sent = await wallet.sendTransaction({
                    to,
                    value: valueWei,
                    nonce: allocated,
                });
                log.info('transaction sent', {
                    method: 'sendEth',
                    hash: sent.hash,
                    nonce: allocated,
                    value: valueWei,
                });
                return { tx: sent, nonce: allocated };
            } catch (err) {
                this.nextNonce = null;
                throw err;
            }
        });

        return this.confirm(tx, 'sendEth', nonce);
    }

    /**
     * Wait for a receipt and insist that the transaction actually succeeded.
     *
     * Previously the receipt's status was copied into the result and never
     * compared, so a reverted transaction was reported to the caller exactly
     * like a successful one.
     */
    private async confirm(
        tx: ethers.TransactionResponse,
        label: string,
        nonce: number,
    ): Promise<ITransactionResult> {
        const timeoutMs = this.provider.txConfirmTimeoutMs;
        const receipt = await tx.wait(1, timeoutMs);

        if (!receipt) {
            // Still pending. Say so with the details an operator needs to
            // find and replace it, rather than dereferencing null.
            throw new Error(
                `Transaction ${tx.hash} (${label}, nonce ${nonce}) was not confirmed ` +
                    `within ${timeoutMs} ms and may still be pending`,
            );
        }

        if (receipt.status !== 1) {
            throw new Error(
                `Transaction ${tx.hash} (${label}, nonce ${nonce}) reverted ` +
                    `in block ${receipt.blockNumber}`,
            );
        }

        log.info('transaction confirmed', {
            method: label,
            hash: receipt.hash,
            block: receipt.blockNumber,
            gasUsed: receipt.gasUsed,
        });

        return {
            hash: receipt.hash,
            blockNumber: receipt.blockNumber,
            gasUsed: receipt.gasUsed,
            status: receipt.status,
        };
    }

    /** Get current gas price */
    async getGasPrice(): Promise<bigint> {
        const feeData = await this.provider.getProvider().getFeeData();
        return feeData.gasPrice ?? 0n;
    }

    /** Get the wallet's ETH balance */
    async getBalance(): Promise<bigint> {
        const wallet = this.provider.getWallet();
        return this.provider.getProvider().getBalance(wallet.address);
    }

    /**
     * Get the wallet's next nonce, including transactions still in the
     * mempool. Counting only mined transactions returns a nonce that is
     * already taken whenever one is in flight.
     */
    async getNonce(): Promise<number> {
        const wallet = this.provider.getWallet();
        return this.provider.getProvider().getTransactionCount(wallet.address, 'pending');
    }
}

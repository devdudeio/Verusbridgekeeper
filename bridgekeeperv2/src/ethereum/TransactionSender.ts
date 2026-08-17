/**
 * TransactionSender — gas estimation, nonce management, transaction submission.
 * Uses ethers' built-in tx.wait(confirms, timeout) for confirmation timeouts.
 * Replaces the scattered tx logic in ethInteractor.js.
 */

import { ethers } from 'ethers';
import { EthereumProvider } from './EthereumProvider';
import { ITransactionResult } from './types';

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
     * Serialise submissions.
     *
     * Nonce allocation and the actual send have to be atomic with respect to
     * each other: the RPC layer releases its queue when a handler exceeds its
     * timeout, so two submissions really can overlap, and two transactions
     * sent with the same nonce means one silently replaces the other.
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
        return this.enqueue(async () => {
            // Estimate with the overrides applied. Estimating without them
            // ignores `value` and `from`, which can change the gas an
            // execution needs.
            const gasEstimate = await contract[method].estimateGas(...args, overrides ?? {});

            // An explicit gasLimit from the caller wins; otherwise use the
            // estimate plus 20%. Previously `{ gasLimit, ...overrides }` let a
            // spread silently erase the computed limit, including when the
            // caller passed gasLimit: undefined.
            const gasLimit = overrides?.gasLimit ?? (gasEstimate * 120n) / 100n;
            const nonce = await this.allocateNonce();

            try {
                const tx = (await contract[method](...args, {
                    ...overrides,
                    gasLimit,
                    nonce,
                })) as ethers.TransactionResponse;

                console.log(
                    `tx sent: ${method} hash=${tx.hash} nonce=${nonce} gasLimit=${gasLimit}`,
                );

                return await this.confirm(tx, method, nonce);
            } catch (err) {
                // The nonce may or may not have been consumed; resynchronise
                // from the chain rather than guessing.
                this.nextNonce = null;
                throw err;
            }
        });
    }

    /** Send raw ETH to an address */
    async sendEth(to: string, valueWei: bigint): Promise<ITransactionResult> {
        return this.enqueue(async () => {
            const wallet = this.provider.getWallet();
            const nonce = await this.allocateNonce();

            try {
                const tx = await wallet.sendTransaction({ to, value: valueWei, nonce });
                console.log(`tx sent: sendEth hash=${tx.hash} nonce=${nonce} value=${valueWei}`);
                return await this.confirm(tx, 'sendEth', nonce);
            } catch (err) {
                this.nextNonce = null;
                throw err;
            }
        });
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

        console.log(
            `tx confirmed: ${label} hash=${receipt.hash} block=${receipt.blockNumber} ` +
                `gasUsed=${receipt.gasUsed}`,
        );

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

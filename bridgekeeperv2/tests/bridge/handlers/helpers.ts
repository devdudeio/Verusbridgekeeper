/**
 * Handler test helpers — mock dependencies for bridge handler unit tests.
 *
 * These doubles used to be five `as any` casts and a final
 * `as IHandlerDependencies`, because IHandlerDependencies named the five
 * implementation classes and no double can be an EthereumProvider. Nothing at
 * the seam was type-checked: a signature could change on either side and the
 * mocks would keep answering in the old shape.
 *
 * They are now typed against the port interfaces, so each double must offer
 * exactly what handlers may call. Adding a method here that the port does not
 * declare is an error, and so is dropping one a handler uses.
 *
 * Four narrow casts remain, confined to the helpers below: ethers' Contract,
 * Block, Wallet and TransactionResponse carry far more members than a double
 * can supply, and handlers index into a contract by method name rather than
 * using its declared surface.
 */

import { vi } from 'vitest';
import type { ethers } from 'ethers';
import type { IHandlerDependencies } from '../../../src/bridge/handlers/types';
import type {
    ICachePort,
    IProviderPort,
    IContractsPort,
    ITxSenderPort,
    IConfigPort,
} from '../../../src/bridge/handlers/ports';
import { ETH_PROOF, EXPORT_SET, DELEGATOR_ADDRESS } from '../../fixtures/exportSet';

/** A contract double. Handlers only ever reach it by method name. */
const asContract = (methods: Record<string, unknown>): ethers.Contract =>
    methods as unknown as ethers.Contract;

/** A block double carrying only the fields the handlers read. */
const asBlock = (fields: Record<string, unknown>): ethers.Block =>
    fields as unknown as ethers.Block;

const asTransaction = (fields: Record<string, unknown>): ethers.TransactionResponse =>
    fields as unknown as ethers.TransactionResponse;

const asWallet = (fields: Record<string, unknown>): ethers.Wallet =>
    fields as unknown as ethers.Wallet;

/** A TTL'd store double. */
function mockStore() {
    return { get: vi.fn().mockReturnValue(null), set: vi.fn() };
}

/**
 * Create a set of fully-mocked handler dependencies.
 * Every method is a vitest mock (`vi.fn()`), so callers can set return
 * values via `.mockResolvedValue()` / `.mockReturnValue()`.
 */
export function createMockDeps(overrides?: Partial<IHandlerDependencies>): IHandlerDependencies {
    const cache: ICachePort = {
        api: mockStore(),
        submissions: mockStore(),
        block: mockStore(),
        import: mockStore(),
    };

    const provider: IProviderPort = {
        getBlock: vi.fn().mockResolvedValue(asBlock({ number: 100, timestamp: 1700000000 })),
        isOnline: vi.fn().mockResolvedValue(true),
        // No transaction of ours in the mempool unless a test says otherwise.
        hasPendingTransactionTo: vi.fn().mockResolvedValue(false),
        // Intent-shaped API: handlers no longer reach through getProvider()
        // to issue their own JSON-RPC.
        getStorageProof: vi.fn().mockResolvedValue(ETH_PROOF),
        getBlockWithTransaction: vi.fn().mockResolvedValue({
            block: asBlock({
                number: 100,
                stateRoot: '0x' + 'ab'.repeat(32),
                hash: '0x' + 'cd'.repeat(32),
                difficulty: 0n,
                transactions: ['0x1234'],
            }),
            transaction: asTransaction({ gasPrice: 100000000000n }),
        }),
        getWallet: vi
            .fn()
            .mockReturnValue(asWallet({ address: '0x1234567890abcdef1234567890abcdef12345678' })),
    };

    const contracts: IContractsPort = {
        getDelegator: vi.fn().mockReturnValue(
            asContract({
                claimableFees: vi.fn().mockResolvedValue(0n),
                revokeWithMainAddress: {
                    staticCall: vi.fn().mockResolvedValue(undefined),
                },
                getcurrency: vi.fn().mockResolvedValue('0x'),
                bestForks: vi.fn().mockResolvedValue('0x'),
                setLatestData: {
                    staticCall: vi.fn().mockResolvedValue(undefined),
                },
                submitImports: {
                    staticCall: vi.fn().mockResolvedValue(undefined),
                    estimateGas: vi.fn().mockResolvedValue(500000n),
                },
                checkImport: vi.fn().mockResolvedValue(false),
                lastImportInfo: vi.fn().mockResolvedValue('0x' + '00'.repeat(128)),
                getAddress: vi.fn().mockResolvedValue(DELEGATOR_ADDRESS),
            }),
        ),
        getDelegatorReadOnly: vi.fn().mockReturnValue(
            asContract({
                claimableFees: vi.fn().mockResolvedValue(0n),
                getcurrency: vi.fn().mockResolvedValue('0x'),
                bestForks: vi.fn().mockResolvedValue('0x'),
                lastImportInfo: vi.fn().mockResolvedValue('0x' + '00'.repeat(128)),
                lastTxIdImport: vi.fn().mockResolvedValue('0x' + '11'.repeat(32)),
                getAddress: vi.fn().mockResolvedValue(DELEGATOR_ADDRESS),
                // Used by GetExportsHandler; absent before the export
                // characterization test needed them.
                exportHeights: vi.fn().mockResolvedValue(1000n),
                // Only .staticCall is stubbed. The ABI marks this method
                // nonpayable, so a plain call is dispatched to
                // sendTransaction and fails on a signer-less contract; a
                // double that answers both would hide that.
                getReadyExportsByRange: Object.assign(
                    vi.fn(() => {
                        throw new Error('contract runner does not support sending transactions');
                    }),
                    { staticCall: vi.fn().mockResolvedValue([EXPORT_SET]) },
                ),
            }),
        ),
    };

    const txSender: ITxSenderPort = {
        sendContractTransaction: vi.fn().mockResolvedValue({
            hash: '0xabcdef',
            blockNumber: 101,
            gasUsed: 200000n,
            status: 1,
        }),
    };

    const config: IConfigPort = {
        ticker: 'VRSCTEST',
    };

    // Spending permitted by default; tests that exercise the brakes override it.
    const policy = { importsDisabled: false, submissionsDisabled: false };

    return {
        cache,
        provider,
        contracts,
        txSender,
        config,
        policy,
        ...overrides,
    };
}

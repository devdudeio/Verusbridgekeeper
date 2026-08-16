/**
 * Fixtures for the getexports path.
 *
 * Shapes come from abi/VerusDelegator.json (getReadyExportsByRange) and from
 * the VRSCTEST identifiers in src/config/constants.ts. The byte values are
 * synthetic — they are here to pin serializer behaviour, not to reproduce a
 * specific historical export.
 */

import type { IContractExportSet, IContractTransfer } from '../../src/bridge/handlers/types';

/** vETH currency, VRSCTEST (CHAIN_CONFIG.VETH_ID_HEX) */
export const VETH_HEX = '0x67460C2f56774eD27EeB8685f29f6CEC0B090B00';
/** VRSCTEST system currency (CHAIN_CONFIG.HEX_CURRENCIES) */
export const VRSCTEST_HEX = '0xA6ef9ea235635E328124Ff3429dB9F9E91b64e2d';
/** Bridge currency, VRSCTEST (CHAIN_CONFIG.BRIDGE_CURRENCY_HEX) */
export const BRIDGE_HEX = '0xffEce948b8A38bBcC813411D2597f7f8485a0689';

/** Transfer flag: cross-system transfer */
const CROSS_SYSTEM = 0x40;

/**
 * Two transfers whose currencies appear in *descending* uint160 order
 * (0xA6ef… before 0x67460C…).
 *
 * That ordering is deliberate. A CCurrencyValueMap is a sorted map on the
 * wire, so the serialized order must not depend on the order the transfers
 * arrived in. Building the fixture this way means the snapshot records
 * whichever behaviour the code actually has.
 */
export const TRANSFERS: IContractTransfer[] = [
    {
        version: 1,
        currencyvalue: { currency: VRSCTEST_HEX, amount: 100000000n },
        flags: 0,
        feecurrencyid: VETH_HEX,
        fees: 25000n,
        destination: {
            destinationtype: 2, // R-address
            destinationaddress: '0x1234567890abcdef1234567890abcdef12345678',
        },
        destcurrencyid: VRSCTEST_HEX,
        destsystemid: '0x0000000000000000000000000000000000000000',
        secondreserveid: '0x0000000000000000000000000000000000000000',
    },
    {
        version: 1,
        currencyvalue: { currency: VETH_HEX, amount: 500000000n },
        flags: CROSS_SYSTEM,
        feecurrencyid: VETH_HEX,
        fees: 30000n,
        destination: {
            destinationtype: 4, // i-address
            destinationaddress: '0xfedcba0987654321fedcba0987654321fedcba09',
        },
        destcurrencyid: VRSCTEST_HEX,
        destsystemid: VRSCTEST_HEX,
        secondreserveid: '0x0000000000000000000000000000000000000000',
    },
];

export const EXPORT_SET: IContractExportSet = {
    exportHash: '0x' + 'ab'.repeat(32),
    prevExportHash: '0x' + 'cd'.repeat(32),
    startHeight: 1000n,
    endHeight: 1010n,
    transfers: TRANSFERS,
};

/**
 * An eth_getProof response, shaped as the JSON-RPC endpoint returns it:
 * hex quantity strings, RLP-encoded proof nodes of differing lengths so the
 * compact-size length prefixes are actually exercised.
 */
export const ETH_PROOF = {
    address: '0xcaa98a4ec79dac8a06cb3bfdcf5351b6576d939f',
    balance: '0x0',
    codeHash: '0x' + '11'.repeat(32),
    nonce: '0x1',
    storageHash: '0x' + '22'.repeat(32),
    accountProof: ['0x' + 'aa'.repeat(532), '0x' + 'bb'.repeat(83), '0x' + 'cc'.repeat(17)],
    storageProof: [
        {
            key: '0x' + '33'.repeat(32),
            value: '0x1',
            proof: ['0x' + 'dd'.repeat(70), '0x' + 'ee'.repeat(33)],
        },
    ],
};

/** The delegator address the storage proof is requested against. */
export const DELEGATOR_ADDRESS = '0xcaa98a4ec79dac8a06cb3bfdcf5351b6576d939f';

/** getexports params: [chainname, heightstart, heightend] for VRSCTEST. */
export const GETEXPORTS_PARAMS = ['iJhCezBExJHvtyH3fGhNnt2NhU4Ztkf2yq', 1000, 1010];

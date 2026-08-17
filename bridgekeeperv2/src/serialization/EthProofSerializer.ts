/**
 * EthProofSerializer — binary form of an eth_getProof response.
 *
 * Lifted verbatim from GetExportsHandler, where the live implementation had
 * grown alongside an unused module of the same name encoding a different
 * format (no version, type, address, balance, codeHash, nonce or
 * storageHash). That twin is deleted; this is the code that has been on the
 * wire.
 *
 * Layout:
 *   version(1) | type(1) | accountProofCount(4 LE) | branchType(1)
 *   | merkleBranchBase(1) | accountProof | address(20)
 *   | balance(32, byte-reversed) | codeHash(32) | nonce(varint)
 *   | storageHash(32) | storageKey(32) | storageProof
 */

import { TRANSFER_TYPE_ETH } from '../config/constants';
import { removeHexPrefix, reverseHex, padHex } from '../utils/hex';
import { writeVarInt, writeCompactSize } from './primitives';

/**
 * Serialize a full eth_getProof response into a binary buffer.
 * Format: version(1) + type(1) + accountProofCount(4) + branchType(1) + merkleBranchBase(1) +
 *         serializedAccountProof + address(20) + balance(32 LE) + codeHash(32) +
 *         nonce(varint) + storageHash(32) + storageKey(32) + serializedStorageProof
 */
export function serializeEthFullProof(ethProof: Record<string, unknown>): Buffer {
    const parts: Buffer[] = [];

    // Version byte
    const version = Buffer.alloc(1);
    version.writeUInt8(1);
    parts.push(version);

    // Type byte (ETH proof type)
    const type = Buffer.alloc(1);
    type.writeUInt8(TRANSFER_TYPE_ETH);
    parts.push(type);

    // Account proof count (always 1 for single proof)
    const countBuf = Buffer.alloc(4);
    countBuf.writeUInt32LE(1);
    parts.push(countBuf);

    // Branch type (4 = ETH)
    const branchType = Buffer.alloc(1);
    branchType.writeUInt8(4);
    parts.push(branchType);

    // Merkle branch base (also 4)
    const merkleBranchBase = Buffer.alloc(1);
    merkleBranchBase.writeUInt8(4);
    parts.push(merkleBranchBase);

    // Serialize account proof
    const accountProof = ethProof['accountProof'] as string[];
    parts.push(serializeProofArray(accountProof));

    // Address (20 bytes)
    const address = ethProof['address'] as string;
    parts.push(Buffer.from(removeHexPrefix(address), 'hex'));

    // Balance as 32 bytes LE-reversed
    const balance = ethProof['balance'] as string;
    const balanceHex = removeHexPrefix(
        typeof balance === 'string' ? balance : '0x' + BigInt(balance).toString(16),
    );
    const balancePadded = reverseHex(padHex(balanceHex, 32));
    parts.push(Buffer.from(balancePadded, 'hex'));

    // Code hash (32 bytes)
    const codeHash = ethProof['codeHash'] as string;
    parts.push(Buffer.from(removeHexPrefix(codeHash), 'hex'));

    // Nonce as varint
    const nonce =
        typeof ethProof['nonce'] === 'string'
            ? parseInt(ethProof['nonce'] as string, 16)
            : Number(ethProof['nonce']);
    parts.push(writeVarInt(nonce));

    // Storage hash (32 bytes)
    const storageHash = ethProof['storageHash'] as string;
    parts.push(Buffer.from(removeHexPrefix(storageHash), 'hex'));

    // Storage proof (first entry only). eth_getProof returns one entry per
    // requested key and the caller requests exactly one; an empty array means
    // the node answered something else, which is worth saying rather than
    // failing on a property of undefined.
    const storageProof = (ethProof['storageProof'] as Array<Record<string, unknown>>)[0];
    if (!storageProof) {
        throw new Error('eth_getProof returned no storageProof entry');
    }
    const storageKey = removeHexPrefix(storageProof['key'] as string);
    parts.push(Buffer.from(padHex(storageKey, 32), 'hex'));
    parts.push(serializeProofArray(storageProof['proof'] as string[]));

    return Buffer.concat(parts);
}

/**
 * Serialize an array of RLP proof nodes: varint(count) + [compactSize(len) + data]...
 */
export function serializeProofArray(proofArray: string[]): Buffer {
    const parts: Buffer[] = [writeVarInt(proofArray.length)];

    for (const element of proofArray) {
        const data = Buffer.from(removeHexPrefix(element), 'hex');
        parts.push(writeCompactSize(data.length));
        parts.push(data);
    }

    return Buffer.concat(parts);
}

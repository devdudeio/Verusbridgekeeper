/**
 * The MakerDAO DSR Pot, as the diagnostic tools read it.
 *
 * Two tools each declared their own copy of this ABI — BurnDaiTool with
 * `chi` only, DiagnosticsTool with all three — and reached the methods
 * through ethers' index signature, where a typo type-checks and the compiler
 * cannot say whether a method exists. One declaration, named once.
 *
 * See src/ethereum/delegator.ts for the same treatment of the bridge's own
 * contract, and for why the arguments stay untyped.
 */

import type { BaseContractMethod } from 'ethers';

/** ABI fragments for the three accessors the tools call. */
export const POT_ABI = [
    'function chi() view returns (uint256)',
    'function rho() view returns (uint256)',
    'function pie(address) view returns (uint256)',
];

type PotCall = BaseContractMethod<Array<unknown>, bigint, bigint>;

/** The Pot's rate accumulator and per-address balances. */
export interface IPotContract {
    /** Rate accumulator. */
    chi: PotCall;
    /** Timestamp of the last drip. */
    rho: PotCall;
    /** Normalised DAI balance of an address. */
    pie: PotCall;
}

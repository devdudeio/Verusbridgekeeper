/**
 * Shapes the serializers actually read.
 *
 * This file previously described a notarization with camelCase fields —
 * currencyId, notarizationHeight, prevNotarizationTxid, compactPower — and
 * proofRoots as a map. NotarizationCodec reads none of those: the Verus
 * daemon sends lowercase keys (currencyid, notarizationheight,
 * prevnotarizationtxid, power) and proofroots as an array. The interface had
 * never been used by anything, so nothing caught the mismatch.
 *
 * Adopting the old interface and relaxing the codec to fit would have
 * encoded a shape the daemon does not send. These types describe the payload
 * as it actually arrives, derived from what the codec reads and checked
 * against a real notarization pulled from verusd.
 */

/** A transfer destination as the daemon serializes it. */
export interface INotarizationProposer {
    type: number;
    address: string;
    auxdests?: Array<{ type: number; address: string }>;
}

/** A proof root inside a notarization. */
export interface INotarizationProofRoot {
    version: number;
    /** 1 = Verus, 2 = Ethereum. Type 2 additionally carries a gasprice. */
    type: number;
    systemid: string;
    height: number;
    stateroot: string;
    blockhash: string;
    power: string;
    gasprice?: string | number;
}

/** A node entry: a network address plus the identity running it. */
export interface INotarizationNode {
    networkaddress: string;
    nodeidentity: string;
}

/**
 * A notarization in the daemon's JSON form, as passed to
 * `submitacceptednotarization` and consumed by NotarizationCodec.
 *
 * Currency states stay Record<string, unknown>: their contents vary with the
 * currency's flags — a fractional currency carries reservecurrencies where
 * others carry launchcurrencies — and inventing a union here would assert
 * more than has been verified.
 */
export interface INotarization {
    version: number;

    /** Flag booleans; the codec folds these into a varint flags field. */
    launchcleared?: boolean;
    launchconfirmed?: boolean;
    launchcomplete?: boolean;
    refunding?: boolean;
    contractupgrade?: boolean;

    proposer: INotarizationProposer;
    currencyid: string;
    currencystate: Record<string, unknown>;

    notarizationheight: number;
    prevnotarizationtxid: string;
    prevnotarizationout: number;
    hashprevcrossnotarization: string;
    prevheight: number;

    /** Array of single-key objects: { [currencyid]: state }. */
    currencystates: Array<Record<string, unknown>>;
    proofroots: INotarizationProofRoot[];
    nodes?: INotarizationNode[];
}

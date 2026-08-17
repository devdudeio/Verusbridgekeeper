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
 * One currency inside a coinbase currency state's `currencies` map.
 *
 * Every member is a field NotarizationCodec.serializeIntArray writes, in the
 * order it writes them. Values arrive from the daemon as decimal strings and
 * from a round-trip as numbers, so both are accepted.
 */
export interface ICurrencyStateEntry {
    reservein: string | number;
    primarycurrencyin: string | number;
    reserveout: string | number;
    lastconversionprice: string | number;
    viaconversionprice: string | number;
    fees: string | number;
    priorweights: string | number;
    conversionfees: string | number;
}

/** A reserve or launch currency: the three parallel arrays a currency state writes. */
export interface IReserveCurrency {
    currencyid: string;
    weight: string | number;
    reserves: string | number;
}

/**
 * CCurrencyState, as the codec reads it.
 *
 * `reservecurrencies` and `launchcurrencies` are both optional because which
 * one is present depends on the currency's flags — isFractional picks between
 * them — and a state carries one, not both.
 */
export interface ICurrencyState {
    version: number;
    flags: number;
    currencyid: string;
    reservecurrencies?: IReserveCurrency[];
    launchcurrencies?: IReserveCurrency[];
    initialsupply: string | number;
    emitted: string | number;
    supply: string | number;
}

/** CCoinbaseCurrencyState: a currency state plus the coinbase-only fields. */
export interface ICoinbaseCurrencyState extends ICurrencyState {
    primarycurrencyout: string | number;
    preconvertedout: string | number;
    primarycurrencyfees: string | number;
    primarycurrencyconversionfees: string | number;
    currencies?: Record<string, ICurrencyStateEntry>;
}

/**
 * A notarization in the daemon's JSON form, as passed to
 * `submitacceptednotarization` and consumed by NotarizationCodec.
 *
 * Currency states were Record<string, unknown> here, on the grounds that
 * their contents vary with the currency's flags. The variation is real but it
 * is narrow — a fractional currency carries reservecurrencies where others
 * carry launchcurrencies, which is why both are optional above — and leaving
 * the whole state untyped bought nothing: the codec read it with fifteen
 * `as string` assertions that no one checked. ICoinbaseCurrencyState is
 * derived from exactly the fields the codec reads, not from a schema.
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
    currencystate: ICoinbaseCurrencyState;

    notarizationheight: number;
    prevnotarizationtxid: string;
    prevnotarizationout: number;
    hashprevcrossnotarization: string;
    prevheight: number;

    /** Array of single-key objects: { [currencyid]: state }. */
    currencystates: Array<Record<string, ICoinbaseCurrencyState>>;
    proofroots: INotarizationProofRoot[];
    nodes?: INotarizationNode[];
}

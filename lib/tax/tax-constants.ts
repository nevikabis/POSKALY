/**
 * Tax constants shared by the settings model, the Tax tab and the engine.
 * Runtime-free so client bundles can import it.
 */

/**
 * How tax is rounded: `document` works each line's tax out unrounded and
 * rounds the document's total once, sharing it back over the lines (main-app's
 * engine, the default); `line` rounds every line's tax on its own and adds
 * them up, as some tax authorities require.
 */
export const TAX_ROUNDING_MODES = ["document", "line"] as const;
export type TaxRoundingMode = (typeof TAX_ROUNDING_MODES)[number];

/** Which side of the ledger a document's tax lands on (G3 maps them to accounts). */
export const TAX_SIDES = ["output", "input"] as const;
export type TaxSide = (typeof TAX_SIDES)[number];

/** A rate is kept to four places after the point: 7.5, 12.3456 (`rate()` columns, lib/pg/columns.ts). */
export const TAX_RATE_DECIMALS = 4;

/**
 * What a tax rate charges (G4, G16): a percent of the price (the default), a
 * fixed amount per unit sold (a bag levy, a sugar tax per litre, a duty per
 * pack), or a percent held back from a supplier's payment (withholding tax,
 * never in a tax group).
 */
export const TAX_RATE_KINDS = ["percent", "fixed", "withholding"] as const;
export type TaxRateKind = (typeof TAX_RATE_KINDS)[number];

/** The kinds a tax group may charge. */
export const GROUP_TAX_RATE_KINDS = ["percent", "fixed"] as const satisfies readonly TaxRateKind[];

/**
 * The highest percent a rate may charge (G3): some duties (tobacco, alcohol,
 * luxury goods) are above 100%.
 */
export const MAX_TAX_PERCENT = 1000;

/**
 * How a tax group's sales are reported (G8): a VAT or GST return asks for
 * standard-rated, zero-rated, exempt and out-of-scope sales apart. Only a
 * label: what a group charges is its rates.
 */
export const TAX_TREATMENTS = ["standard", "zero_rated", "exempt", "out_of_scope"] as const;
export type TaxTreatment = (typeof TAX_TREATMENTS)[number];

/** Who may sell tax-free at the till on request (G6): whoever may discount (the default), or only `pos.tax_exempt`. */
export const TAX_EXEMPT_PERMISSION_MODES = ["discount", "own"] as const;
export type TaxExemptPermissionMode = (typeof TAX_EXEMPT_PERMISSION_MODES)[number];

/** The most rates one tax group may charge. */
export const MAX_TAX_GROUP_COMPONENTS = 5;

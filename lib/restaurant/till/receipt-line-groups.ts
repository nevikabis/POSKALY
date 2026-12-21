/**
 * Which of a stored sale's lines print as one receipt row.
 *
 * A restaurant tab takes an item in rounds (each send to the kitchen is its own stored line), so the same
 * dish can sit on the sale twice. The kitchen and the stock need those lines apart; the customer reads one
 * row with the quantities and the amounts added up. The sale itself is never merged: this only decides how
 * its lines are printed, so a void, a return or a refund still finds the line it names.
 *
 * Lines print together only when everything that changes the charge or the dish is the same: the product and
 * variant, the unit and its price, the chosen options, the line's own discount, its tax and its note (and the
 * batches the units came from). A line that cannot prove which product it is (a quotation's) never merges, and
 * neither does a gift card or a combo's part (a combo's parts fold under their combo, as always).
 *
 * Whether the same item merges is the business's choice and the paper's: Settings → Receipt's "One line per item"
 * (`mergeSameItems`, on by default) and never on a fiscal (e-invoiced) paper. `mergesSameItems` is that rule for the
 * callers that hold the setting and the paper; `receiptLineGroups` takes the answer. Off, only a combo's parts group.
 *
 * The Android till has the same rule in Kotlin (domain/ReceiptLineGroups.kt); both are checked by their tests.
 */

/** What a caller tells the groups: false prints each stored line as its own row (a combo's parts still fold). */
export interface ReceiptGrouping {
  mergeSameItems?: boolean;
}

/** The registration states that print nothing fiscal: the document has no e-invoice (the one list every reader of a status uses). */
const NOT_REGISTERED = new Set(["none", "cancelled"]);

/**
 * Whether an e-invoicing status says the document has no registration: none, cancelled, or no status at all (a sale
 * the server never registered). Such a paper prints nothing fiscal and may print its lines grouped; the web's
 * `fiscalSourceOfSale` and `mergesSameItems` both read it, so the two never disagree.
 */
export function hasNoRegistration(fiscalStatus: string | null | undefined): boolean {
  const status = fiscalStatus?.trim();
  return !status || NOT_REGISTERED.has(status);
}

/**
 * Whether a paper prints the same item once: the receipt setting `mergeSameItems` (only an explicit false turns it
 * off) and a sale without an e-invoicing registration (`fiscalStatus`: a fiscal paper prints its lines as they were
 * registered). The same test RCP (D-676) applies to the till and template receipts.
 */
export function mergesSameItems(setting: boolean | null | undefined, fiscalStatus?: string | null): boolean {
  return setting !== false && hasNoRegistration(fiscalStatus);
}

/** What of a stored sale's line decides whether it prints with another. */
export interface GroupableReceiptLine {
  /** The combo this line is a part of: its parts print together under the combo. */
  comboId?: string | null;
  productId?: string | null;
  variantId?: string | null;
  name: string;
  unit?: string;
  decimals?: number;
  unitPrice: number;
  lineDiscount?: { type?: string | null; value?: number | null; source?: string | null; promotionId?: string | null } | null;
  tax?: {
    rate: number;
    components?: ReadonlyArray<{ rateId?: string; name: string; rate: number; compound?: boolean; fixed?: number }> | null;
  } | null;
  note?: string | null;
  /** The options chosen, by id. */
  modifiers?: ReadonlyArray<{ optionId: string }> | null;
  batches?: ReadonlyArray<{ number: string; expiry?: string | null; mfg?: string | null }> | null;
  /** The pack the line was taken in (a pack's quantity is counted in packs). */
  packUnitId?: string | null;
  /** A line priced by a customer's contract. */
  contract?: { contractId?: string | null; contractLineId?: string | null } | null;
  /** A gift card line sells or reloads one card: each is its own row. */
  giftCard?: unknown;
  /** BT P3 (D-768): a weighed line with a tare prints its own "Gross − Tare = Net" line, so it is its own row. */
  weight?: { tare: number | string } | null;
  serials?: readonly unknown[];
}

/** The same product sold the same way: the key two lines share when they print as one row; null when a line never merges. */
export function receiptLineKey(line: GroupableReceiptLine): string | null {
  if (!line.productId || line.comboId || line.giftCard || line.serials?.length || Number(line.weight?.tare) > 0) return null;
  return JSON.stringify([
    line.productId,
    line.variantId ?? null,
    line.name,
    line.unit ?? "",
    line.decimals ?? 0,
    line.unitPrice,
    line.lineDiscount ? [line.lineDiscount.type ?? null, line.lineDiscount.value ?? null, line.lineDiscount.source ?? null, line.lineDiscount.promotionId ?? null] : null,
    line.tax ? [line.tax.rate, (line.tax.components ?? []).map((part) => [part.rateId ?? null, part.name, part.rate, part.compound ?? false, part.fixed ?? null])] : null,
    (line.note ?? "").trim(),
    (line.modifiers ?? []).map((choice) => choice.optionId).sort(),
    (line.batches ?? []).map((batch) => [batch.number, batch.expiry ?? null, batch.mfg ?? null]),
    line.contract ? [line.contract.contractId ?? null, line.contract.contractLineId ?? null] : null,
    line.packUnitId ?? null,
  ]);
}

/**
 * The sale's lines in print order, each receipt row as the indices of the lines it holds: a combo's parts together
 * and the same item sold in several rounds together, at the place of the first. A line of its own is `[index]`.
 */
export function receiptLineGroups(lines: ReadonlyArray<GroupableReceiptLine>, options: ReceiptGrouping = {}): number[][] {
  const mergeSameItems = options.mergeSameItems !== false;
  const out: number[][] = [];
  const at = new Map<string, number>();
  lines.forEach((line, index) => {
    const key = line.comboId ? `combo:${line.comboId}` : mergeSameItems ? receiptLineKey(line) : null;
    if (key === null) {
      out.push([index]);
      return;
    }
    const seen = at.get(key);
    if (seen === undefined) {
      at.set(key, out.length);
      out.push([index]);
    } else {
      out[seen]!.push(index);
    }
  });
  return out;
}

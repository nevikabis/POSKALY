import { allocateMoney, currencyMinorUnitExponent, quantizeToCurrency } from "@/lib/intl/money";

/**
 * The tax a journal moved, split by rate (pure).
 *
 * A journal says how much output or input tax a document moved, as one line
 * on `output_tax_payable` or `input_tax_receivable`: the amount the tax
 * report totals. It does not say at which rates. The document's tax
 * snapshots do (M1's per-line components, a bill's `byRate`), frozen when
 * it was made, so a rate changed since never rewrites the past. This module
 * splits the journal's amount by the snapshot:
 *
 * - The journal moved the document's whole tax (a sale, its void, a bill,
 *   a rebuild): each rate gets exactly its snapshot, signed as the journal
 *   moved it. A leftover of up to a minor unit per rate (a document rounded
 *   as a whole while its lines were not) is the `unallocated` rounding.
 * - Anything else (a journal for part of a document, which no rule posts
 *   today): the journal's amount is shared over the snapshot's rates by
 *   their tax, and the split says so (`scaled`).
 * - A document with no snapshot behind its tax (a manual journal on a tax
 *   account): everything is `unallocated`.
 *
 * So the rates always add up to the journals, to the cent.
 */

export interface RateAmount {
  rateId: string;
  name: string;
  code?: string;
  /** Percent. */
  rate: number;
  compound: boolean;
  /** The base the rate was charged on. */
  taxable: number;
  tax: number;
}

interface ComponentLike {
  rateId: unknown;
  name: string;
  code?: string | null;
  rate: number;
  compound?: boolean;
  taxable: number;
  tax: number;
}

/** Adds `components` (each × `factor`) into the split by rate id. */
function addComponents(into: Map<string, RateAmount>, components: readonly ComponentLike[] | undefined, factor = 1): void {
  for (const component of components ?? []) {
    const rateId = String(component.rateId);
    const row = into.get(rateId) ?? {
      rateId,
      name: component.name,
      ...(component.code ? { code: component.code } : {}),
      rate: Number(component.rate) || 0,
      compound: Boolean(component.compound),
      taxable: 0,
      tax: 0,
    };
    row.taxable += (Number(component.taxable) || 0) * factor;
    row.tax += (Number(component.tax) || 0) * factor;
    into.set(rateId, row);
  }
}

function finish(split: Map<string, RateAmount>, currency: string): RateAmount[] {
  return [...split.values()]
    .map((row) => ({ ...row, taxable: quantizeToCurrency(row.taxable, currency), tax: quantizeToCurrency(row.tax, currency) }))
    .filter((row) => row.tax !== 0 || row.taxable !== 0)
    .sort((a, b) => b.rate - a.rate || a.name.localeCompare(b.name));
}

/** A sale's output tax by rate: its lines' snapshots. */
export function saleTaxSplit(
  lines: ReadonlyArray<{ tax?: { components?: readonly ComponentLike[] } | null }>,
  currency: string,
): RateAmount[] {
  const split = new Map<string, RateAmount>();
  for (const line of lines) addComponents(split, line.tax?.components);
  return finish(split, currency);
}

/**
 * A return's output tax by rate: each returned line's refunded tax, shared
 * over its sale line's components by their tax; the base by the share of
 * the line's units taken back.
 */
export function saleReturnTaxSplit(
  returned: ReadonlyArray<{ saleLineId: unknown; qty: number; tax: number }>,
  saleLines: ReadonlyMap<string, { qty: number; tax?: { tax?: number; components?: readonly ComponentLike[] } | null }>,
  currency: string,
): RateAmount[] {
  const split = new Map<string, RateAmount>();
  for (const line of returned) {
    const saleLine = saleLines.get(String(line.saleLineId));
    const components = saleLine?.tax?.components ?? [];
    if (!saleLine || components.length === 0) continue;
    const share = saleLine.qty > 0 ? Math.min(1, line.qty / saleLine.qty) : 0;
    const taxes = allocateMoney(
      Number(line.tax) || 0,
      components.map((component) => Math.abs(Number(component.tax) || 0)),
      currency,
    );
    components.forEach((component, index) => {
      addComponents(split, [{ ...component, taxable: (Number(component.taxable) || 0) * share, tax: taxes[index] ?? 0 }]);
    });
  }
  return finish(split, currency);
}

/** A supplier bill's input tax by rate: its `byRate` (what the bill's lines charged, rate by rate). */
export function billTaxSplit(byRate: readonly ComponentLike[] | undefined, currency: string): RateAmount[] {
  const split = new Map<string, RateAmount>();
  addComponents(split, byRate);
  return finish(split, currency);
}

/**
 * A purchase return's input tax by rate: each billed part's tax, shared over
 * its bill line's components; the base by the share of the line's units.
 * Units not billed yet carry no tax (they leave at the receipt's cost).
 */
export function purchaseReturnTaxSplit(
  parts: ReadonlyArray<{ billLineId: unknown; quantity: number; tax: number }>,
  billLines: ReadonlyMap<string, { quantity: number; tax?: { components?: readonly ComponentLike[] } | null }>,
  currency: string,
): RateAmount[] {
  const split = new Map<string, RateAmount>();
  for (const part of parts) {
    const billLine = billLines.get(String(part.billLineId));
    const components = billLine?.tax?.components ?? [];
    if (!billLine || components.length === 0) continue;
    const share = billLine.quantity > 0 ? Math.min(1, part.quantity / billLine.quantity) : 0;
    const taxes = allocateMoney(
      Number(part.tax) || 0,
      components.map((component) => Math.abs(Number(component.tax) || 0)),
      currency,
    );
    components.forEach((component, index) => {
      addComponents(split, [{ ...component, taxable: (Number(component.taxable) || 0) * share, tax: taxes[index] ?? 0 }]);
    });
  }
  return finish(split, currency);
}

export interface JournalTaxSplit {
  rows: RateAmount[];
  /** Tax the snapshot does not account for (rounding, or no snapshot at all). */
  unallocated: number;
  /** The journal moved part of the document's tax: the rows are shares, not the snapshot. */
  scaled: boolean;
}

/**
 * Splits `amount` (the tax a journal moved, signed: + raised the tax
 * account, − lowered it) by the document's snapshot.
 */
export function splitJournalTax(amount: number, snapshot: readonly RateAmount[], currency: string): JournalTaxSplit {
  const q = (value: number) => quantizeToCurrency(value, currency);
  const total = q(snapshot.reduce((sum, row) => sum + row.tax, 0));
  if (amount === 0) return { rows: [], unallocated: 0, scaled: false };
  if (total === 0) return { rows: [], unallocated: q(amount), scaled: false };
  const sign = amount > 0 === total > 0 ? 1 : -1;
  const minor = 10 ** -currencyMinorUnitExponent(currency);
  const leftover = q(amount - sign * total);
  if (Math.abs(leftover) <= minor * (snapshot.length + 1) + 1e-9) {
    return {
      rows: snapshot.map((row) => ({ ...row, taxable: q(sign * row.taxable), tax: q(sign * row.tax) })),
      unallocated: leftover,
      scaled: false,
    };
  }
  const factor = amount / total;
  const taxes = allocateMoney(amount, snapshot.map((row) => Math.abs(row.tax)), currency);
  return {
    rows: snapshot.map((row, index) => ({ ...row, taxable: q(row.taxable * factor), tax: taxes[index] ?? 0 })),
    unallocated: 0,
    scaled: true,
  };
}

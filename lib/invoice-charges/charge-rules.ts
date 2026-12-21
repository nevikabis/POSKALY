/**
 * BT Lane H Hardware (D-776; 00-shared-foundations.md "Typed invoice charges"): the charge codes and their rules, pure and
 * client-safe (the till's Charges dialog builds the same line the server reads).
 *
 * A till sale's charge is a custom line of the sale (`label`, `price`) carrying `charge: { code }`: the sale writer prices,
 * taxes and rounds it like any custom line, the receipt and the invoice print it as a line, a return of the line refunds
 * it. The charge ledger (`invoice_charges`) keeps its code beside it, so the charges are read by code (the report) and
 * never mistaken for a purchase's landed cost (which is the goods receipt's and goes into stock cost).
 */

export const CHARGE_CODES = ["transport", "loading", "cutting", "other"] as const;
export type ChargeCode = (typeof CHARGE_CODES)[number];

export const CHARGE_LABELS: Readonly<Record<ChargeCode, string>> = Object.freeze({
  transport: "Transport charge",
  loading: "Loading charge",
  cutting: "Cutting charge",
  other: "Other charge",
});

export const CHARGE_LABEL_MAX = 200;
export const MAX_DOC_CHARGES = 20;

export function isChargeCode(value: unknown): value is ChargeCode {
  return typeof value === "string" && (CHARGE_CODES as readonly string[]).includes(value);
}

/** The line a till adds for a charge (the custom line the sale writer takes). */
export function chargeLineOf(input: { code: ChargeCode; amount: number; label?: string | null; cutJobId?: string | null }): {
  label: string;
  price: number;
  qty: 1;
  charge: { code: ChargeCode; cutJobId?: string };
} {
  const label = (input.label?.trim() || CHARGE_LABELS[input.code]).slice(0, CHARGE_LABEL_MAX);
  return { label, price: Math.round(Number(input.amount) * 100) / 100, qty: 1, charge: { code: input.code, ...(input.cutJobId ? { cutJobId: input.cutJobId } : {}) } };
}

/** A planned charge's tax at its rate, rounded to the currency's 2 places. */
export function chargeTaxOf(amount: number, ratePercent: number | null | undefined): number {
  const rate = Number(ratePercent ?? 0);
  if (!(rate > 0)) return 0;
  return Math.round(Number(amount) * rate) / 100;
}

/** A planned charge's problems (pure). */
export function plannedChargeProblems(input: { code: unknown; amount: unknown; taxRate?: unknown; label?: unknown }): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const add = (field: string, message: string) => (errors[field] ??= []).push(message);
  if (!isChargeCode(input.code)) add("code", "Choose transport, loading, cutting or other");
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) add("amount", "The charge is more than nothing");
  if (input.taxRate !== undefined && input.taxRate !== null) {
    const rate = Number(input.taxRate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) add("taxRate", "The tax rate is 0 to 100");
  }
  if (typeof input.label === "string" && input.label.trim().length > CHARGE_LABEL_MAX) add("label", `At most ${CHARGE_LABEL_MAX} characters`);
  return errors;
}

export type ChargeState = "active" | "void" | "reversed" | "partly_reversed";

/** A sale charge's state from its line's return and the sale's void (worked out when read). */
export function saleChargeState(input: { status: string; saleStatus: string; qty: number; returnedQty: number }): ChargeState {
  if (input.status === "void" || input.saleStatus === "voided") return input.status === "void" ? "void" : "reversed";
  if (input.returnedQty <= 0) return "active";
  return input.returnedQty >= input.qty ? "reversed" : "partly_reversed";
}

/**
 * The till's receipt on the default template (D-P02, D-P14, §4.8, §4.10).
 *
 * The receipt default rides in the till's snapshot (`POSSnapshot.receiptTemplate`)
 * with its words, so a receipt prints the same way online and offline. The
 * context is built from the very payload the standard receipt prints
 * (`ReceiptPrintPayload`), with the identity the standard receipt uses: the
 * snapshot's `receipt` (Settings → Receipt, the branch's own lines applied).
 * A sale reprinted at another branch's till names its own branch, without
 * this one's code and address, exactly as `renderReceipt` does.
 *
 * Client-safe: types and pure functions only.
 */
import type { ReceiptPrintPayload } from "@/lib/pos/pos-types";
import type { ReceiptTemplate } from "@/lib/settings/sections/receipt";
import { buildPrintContext } from "./context";
import type { PrintContext, PrintIdentity } from "./context-types";
import type { InvoiceTemplate } from "./types";
import type { PrintWords } from "./words";

/** What the snapshot carries for the till's receipt; null with no default or over the size cap. */
export interface TillReceiptTemplate {
  template: InvoiceTemplate;
  /** The template's words, in its own language (D-P13). */
  words: PrintWords;
  /** The business's time zone (Settings → General), for the printed date. */
  timeZone?: string;
}

/** The identity a receipt prints, as the standard receipt resolves it for this sale. */
export function tillReceiptIdentity(receipt: ReceiptTemplate, sale: Pick<ReceiptPrintPayload, "branchName">): PrintIdentity {
  const ownBranch = !sale.branchName || sale.branchName === receipt.branchName;
  return {
    logoUrl: receipt.logoUrl,
    businessName: receipt.businessName,
    address: ownBranch ? receipt.address : "",
    phone: receipt.phone,
    email: receipt.email,
    branchName: ownBranch ? receipt.branchName : (sale.branchName ?? ""),
    branchCode: ownBranch ? receipt.branchCode : "",
    header: receipt.header,
    footer: receipt.footer,
    // G1: the business's tax number, when there is one and Settings → Receipt prints tax numbers.
    ...(receipt.showTaxNumbers !== false && receipt.taxNumber ? { taxNumber: receipt.taxNumber, taxNumberLabel: receipt.taxNumberLabel ?? "" } : {}),
  };
}

/**
 * The tender kind behind each name the till printed, for names the till
 * gives one kind only: the till's payload carries its own words ("Cash",
 * "নগদ"), the template names a tender in its own language (D-P13).
 */
export function tenderKindsByLabel(kinds: readonly string[], label: (kind: string) => string): Map<string, string> {
  const byLabel = new Map<string, string>();
  const shared = new Set<string>();
  for (const kind of kinds) {
    const name = label(kind);
    if (byLabel.has(name)) shared.add(name);
    else byLabel.set(name, kind);
  }
  for (const name of shared) byLabel.delete(name);
  return byLabel;
}

/** The render context of a till receipt on the template. */
export function tillReceiptContext(
  sale: ReceiptPrintPayload,
  options: {
    kit: TillReceiptTemplate;
    receipt: ReceiptTemplate;
    currency: string;
    /** The tender kind of a printed tender name (`tenderKindsByLabel`); a name it doesn't know prints as the till wrote it. */
    tenderKinds?: ReadonlyMap<string, string>;
  },
): PrintContext {
  const kinds = options.tenderKinds;
  const payments = kinds
    ? sale.payments.map((payment) => {
        const method = kinds.get(payment.label);
        return method ? { ...payment, method } : payment;
      })
    : sale.payments;
  // v1.1 (W5-T2): the table prints unless Settings → Receipt turns it off; a snapshot from before the option prints it (as the standard receipt does).
  const { tableName, ...withoutTable } = sale;
  const table = options.receipt.showTableNumber !== false && tableName ? { tableName } : {};
  return buildPrintContext({
    category: "receipt",
    source: { ...withoutTable, ...table, payments },
    identity: tillReceiptIdentity(options.receipt, sale),
    words: options.kit.words,
    currency: options.currency,
    timeZone: options.kit.timeZone ?? null,
  });
}

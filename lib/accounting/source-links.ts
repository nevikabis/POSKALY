import type { JournalPartyType, JournalSourceKind } from "@/lib/accounting/journal-sources";

/**
 * Where a journal's document lives in the back office, for the journal and
 * ledger screens' "open the document" links. Client-safe. A kind with no
 * page of its own opens the list that shows it (searched by its number), or
 * the customer it concerns; null when there is nothing to open.
 */
export function sourceHref(
  source: { kind: JournalSourceKind; id: string | null; ref: string | null },
  party?: { type: JournalPartyType | null; id: string | null } | null,
): string | null {
  const id = source.id;
  const search = (path: string) => (source.ref ? `${path}?search=${encodeURIComponent(source.ref)}` : path);
  switch (source.kind) {
    case "sale":
      return id ? `/sales/${id}` : null;
    case "sale_return":
      return search("/sales/returns");
    case "register_session":
      return id ? `/sales/register-sessions/${id}` : null;
    case "goods_receipt":
      return id ? `/purchases/receipts/${id}` : null;
    case "supplier_bill":
      return id ? `/purchases/bills/${id}` : null;
    case "supplier_payment":
      return id ? `/purchases/payments/${id}` : null;
    case "purchase_return":
      return id ? `/purchases/returns/${id}` : null;
    case "stock_adjustment":
      return id ? `/inventory/adjustments/${id}` : null;
    case "stock_count":
      return id ? `/inventory/counts/${id}` : null;
    case "transfer":
      return id ? `/inventory/transfers/${id}` : null;
    case "opening_stock":
      return "/inventory/movements";
    case "gift_card":
      // An import batch's journal (R6) names no one card.
      return id ? `/gift-cards/${id}` : "/gift-cards";
    case "loyalty":
    case "store_credit":
      return party?.type === "customer" && party.id ? `/customers/${party.id}` : null;
    // G2: money in and out that is not a sale or a bill.
    case "customer_receipt":
      return id ? `/accounting/receipts/${id}` : null;
    case "expense":
      return search("/accounting/expenses");
    case "fund_transfer":
    case "opening_balance":
      return "/accounting/cash-bank";
    case "opening_due":
    // Money review gap 1: a write-off has no page of its own; the customer's statement lists it.
    case "customer_write_off":
      if (party?.type === "customer" && party.id) return `/customers/${party.id}`;
      return party?.type === "supplier" && party.id ? `/suppliers/${party.id}` : null;
    case "fixed_asset":
      return id ? `/accounting/fixed-assets/${id}` : "/accounting/fixed-assets";
    // Money review gap 16: the owner's money and loans share one page; a loan opens with its repayments shown.
    case "owner_money":
      return search("/accounting/owner-loans");
    case "loan":
      return id ? `/accounting/owner-loans?tab=loans&loan=${id}` : "/accounting/owner-loans?tab=loans";
    // G15: a tax settlement is listed on the tax report.
    case "tax_settlement":
      return "/accounting/statements/tax";
    // HRM W1-D: advances are listed on HR → Payroll → Advances.
    case "employee_advance":
      return "/hr/payroll?tab=advances";
    // HRM W2-B: a pay run has its page; a payment opens the pay runs found by the run's number.
    case "pay_run":
      return id ? `/hr/payroll/${id}` : "/hr/payroll";
    case "pay_run_payment":
      return search("/hr/payroll");
    case "payroll_liability_payment":
      return "/hr/payroll";
    default:
      return null;
  }
}

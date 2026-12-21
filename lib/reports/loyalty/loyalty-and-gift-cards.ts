import "server-only";

import { loyaltyReport } from "@/lib/loyalty/loyalty-reports";
import { giftCardReport } from "@/lib/gift-cards/gift-card-reports";
import { periodInstants } from "@/lib/reports/report-context";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import type { ReportNote, ReportRow } from "@/lib/reports/report-types";

/**
 * Points and gift cards, through L1's own readers: what was issued,
 * reloaded, redeemed or taken back in the period, and what is still owed to
 * customers — the liabilities G1 books (`loyalty_liability`,
 * `gift_card_liability`). Points and cards belong to the business, not to a
 * branch (L1), so there is no branch filter; the gift card report shows
 * where cards were sold and spent under its business-wide figures (R9).
 * Outstanding is a liability: the report says "owed", never "collected".
 */

const line = (metric: string, count: number | null, amount: number | null, style?: ReportRow["style"]): ReportRow => ({
  cells: { metric: `reports.values.${metric}`, count, amount },
  translate: ["metric"],
  style,
});

export const loyalty = defineReport({
  key: "loyalty",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const { start, end } = periodInstants(input.period!, clock.timezone);
    const report = await loyaltyReport({ from: start, to: new Date(end.getTime() - 1) });
    const rows = [
      line("pointsIssued", report.issued.points, report.issued.value),
      line("pointsTakenBack", report.reversed.points, report.reversed.value),
      line("pointsRedeemed", report.redeemed.points, report.redeemed.value),
      line("pointsAdjusted", report.adjusted.points, report.adjusted.value),
      // CRM 2 P30: only once some have expired, so a business without expiry reads as before.
      ...(report.expired.points ? [line("pointsExpired", report.expired.points, report.expired.value)] : []),
      line("pointsOutstanding", report.outstanding.points, report.outstanding.value, "warning"),
      line("pointsOutstandingBooked", null, report.outstanding.bookedValue, "muted"),
      line("customersHoldingPoints", report.outstanding.customers, null, "muted"),
    ];
    return {
      ...resultFrame("loyalty", input, viewer, clock),
      locationId: null,
      columns: [
        { key: "metric", kind: "text" },
        { key: "count", label: "reports.columns.points", kind: "number" },
        { key: "amount", label: "reports.columns.value", kind: "money" },
      ],
      rows,
      totals: null,
      notes: [{ key: "reports.notes.loyalty", values: { sales: report.issued.sales, redemptions: report.redeemed.sales } }],
      totalRows: rows.length,
      scoped: false,
    };
  },
});

export const giftCards = defineReport({
  key: "gift-cards",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const { start, end } = periodInstants(input.period!, clock.timezone);
    const report = await giftCardReport({ from: start, to: new Date(end.getTime() - 1), now: clock.now });
    // R8: one block per currency, the business's first; a card's money is never added to another currency's.
    const several = report.currencies.length > 1;
    const rows = report.currencies.flatMap((block) => {
      const inBlock = (row: ReportRow): ReportRow => ({ ...row, cells: several ? { currency: block.currency, ...row.cells } : row.cells, currency: block.currency });
      const branch = (metric: string, name: string | null, count: number | null, amount: number): ReportRow => ({
        ...line(metric, count, amount),
        values: { branch: name ?? "—" },
      });
      return [
        line("cardsIssued", block.issued.cards, block.issued.amount),
        line("cardsIssuedAtSales", block.issued.bySource.sale.count, block.issued.bySource.sale.amount, "muted"),
        line("cardsIssuedBackoffice", block.issued.bySource.backoffice.count, block.issued.bySource.backoffice.amount, "muted"),
        line("cardsIssuedImported", block.issued.bySource.import.count, block.issued.bySource.import.amount, "muted"),
        line("cardsReloaded", block.reloaded.count, block.reloaded.amount),
        line("cardsSpent", block.spent.count, block.spent.amount),
        line("cardsGivenBack", block.givenBack.count, block.givenBack.amount),
        line("cardsVoidedByHand", block.voidedByHand.count, block.voidedByHand.amount),
        line("cardsTakenBack", block.takenBack.count, block.takenBack.amount),
        line("cardsBreakage", block.expired.count, block.expired.amount),
        line("cardsOutstanding", block.outstanding.cards, block.outstanding.amount, "warning"),
        line("cardsExpiredUnspent", block.outstanding.expiredCards, block.outstanding.expiredAmount, "muted"),
        // R9: where cards were sold and where they were spent. A negative net: spent here, sold elsewhere.
        ...block.branches.flatMap((flow) => [
          branch("cardsSoldAtBranch", flow.name, flow.sold.count, flow.sold.amount),
          branch("cardsSpentAtBranch", flow.name, flow.spent.count, flow.spent.amount),
          branch("cardsNetAtBranch", flow.name, null, flow.net),
        ]),
      ].map(inBlock);
    });
    const notes: ReportNote[] = [{ key: "reports.notes.giftCards" }];
    if (report.currencies.some((block) => block.branches.length > 0)) notes.push({ key: "reports.notes.giftCardsBranches" });
    if (several) notes.push({ key: "reports.notes.giftCardsCurrencies", values: { currency: report.currency } });
    return {
      ...resultFrame("gift-cards", input, viewer, clock),
      locationId: null,
      columns: [
        ...(several ? [{ key: "currency", kind: "text" as const }] : []),
        { key: "metric", kind: "text" },
        { key: "count", kind: "number" },
        { key: "amount", kind: "money" },
      ],
      rows,
      totals: null,
      notes,
      totalRows: rows.length,
      scoped: false,
    };
  },
});

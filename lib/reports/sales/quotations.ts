import "server-only";

import * as z from "zod";
import { and, gte, lte } from "drizzle-orm";
import { businessDay } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { quotations } from "@/lib/pg/schema";
import { branchCondition } from "@/lib/reports/report-context";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import { userNames } from "@/lib/reports/report-names";
import type { ReportColumn, ReportNote, ReportRow } from "@/lib/reports/report-types";
import { quotationListStatus } from "@/lib/sales/quotations/quotation-rules";
import type { QuotationListStatus, QuotationStatus } from "@/lib/sales/quotations/quotation-types";

/**
 * Quotations (docs/QUOTATION_PLAN.md §4.8): the quotations issued in the
 * period at the branch, as they stand today.
 *
 * - **By status** (the default): how many and what they are worth in each
 *   status, "Expired" read as the list reads it (P6), so the expired row is
 *   the value that ran out unsold. A note gives the conversion rate and the
 *   average days from issue to sale.
 * - **By salesperson**: per person, what they quoted, sent and made into
 *   sales, their conversion rate, the average days to convert and the value
 *   that expired. A quotation with no salesperson named counts under whoever
 *   wrote it. The totals line is the whole period's.
 *
 * Value is the quotation's own total (tax included, as quoted), never the
 * sale's. "Sent" is every quotation the customer was given: sent, accepted,
 * declined or converted, or sent once and since back in draft (P9). The
 * conversion rate is converted ÷ sent. A quotation counts on the day it was
 * issued, so a later edit or extension never moves it to another period.
 */

/** The status rows, in the order a quotation lives. */
const STATUS_ORDER: readonly QuotationListStatus[] = ["draft", "sent", "accepted", "expired", "converted", "declined", "cancelled"];

const REACHED_CUSTOMER: readonly QuotationStatus[] = ["sent", "accepted", "declined", "converted"];

export interface QuotationFact {
  status: QuotationStatus;
  listStatus: QuotationListStatus;
  total: number;
  sent: boolean;
  /** Days from issue to sale; null unless converted. */
  daysToConvert: number | null;
  personId: string;
}

export interface QuotationFold {
  quotations: number;
  value: number;
  sent: number;
  converted: number;
  convertedValue: number;
  /** Percent, one decimal; null with nothing sent. */
  conversionRate: number | null;
  /** One decimal; null with nothing converted. */
  avgDaysToConvert: number | null;
  expired: number;
  expiredValue: number;
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const oneDecimal = (value: number) => Math.round(value * 10) / 10;

/** Adds up a set of quotations. Runtime-free, so the test can check it on its own. */
export function foldQuotations(facts: readonly QuotationFact[], currency: string): QuotationFold {
  let value = 0;
  let sent = 0;
  let converted = 0;
  let convertedValue = 0;
  let days = 0;
  let expired = 0;
  let expiredValue = 0;
  for (const fact of facts) {
    value += fact.total;
    if (fact.sent) sent += 1;
    if (fact.status === "converted") {
      converted += 1;
      convertedValue += fact.total;
      days += Math.max(0, fact.daysToConvert ?? 0);
    }
    if (fact.listStatus === "expired") {
      expired += 1;
      expiredValue += fact.total;
    }
  }
  return {
    quotations: facts.length,
    value: quantizeToCurrency(value, currency),
    sent,
    converted,
    convertedValue: quantizeToCurrency(convertedValue, currency),
    conversionRate: sent > 0 ? oneDecimal((converted / sent) * 100) : null,
    avgDaysToConvert: converted > 0 ? oneDecimal(days / converted) : null,
    expired,
    expiredValue: quantizeToCurrency(expiredValue, currency),
  };
}

/** The period's quotations at the viewer's branches, one fact each. */
async function quotationFacts(window: { from: string; to: string; locationId: string | null }, scope: Parameters<typeof branchCondition>[0], clock: { timezone: string; today: string }): Promise<QuotationFact[]> {
  const rows = await getDb()
    .select({
      status: quotations.status,
      issuedOn: quotations.issuedOn,
      validUntil: quotations.validUntil,
      total: quotations.total,
      sentAt: quotations.sentAt,
      convertedAt: quotations.convertedAt,
      salespersonId: quotations.salespersonId,
      createdBy: quotations.createdBy,
    })
    .from(quotations)
    .where(and(gte(quotations.issuedOn, window.from), lte(quotations.issuedOn, window.to), branchCondition(scope, window.locationId, quotations.locationId)));
  return rows.map((row) => {
    const issuedOn = String(row.issuedOn);
    const status = row.status;
    return {
      status,
      listStatus: quotationListStatus({ status, validUntil: String(row.validUntil) }, clock.today),
      total: Number(row.total) || 0,
      sent: row.sentAt !== null || REACHED_CUSTOMER.includes(status),
      daysToConvert: status === "converted" && row.convertedAt ? daysBetween(issuedOn, businessDay(row.convertedAt, clock.timezone)) : null,
      personId: String(row.salespersonId ?? row.createdBy),
    };
  });
}

const QuotationParams = z.object({ groupBy: z.enum(["status", "salesperson"]).default("status") });

const PERSON_COLUMNS: ReportColumn[] = [
  { key: "salesperson", kind: "text" },
  { key: "quotations", kind: "number" },
  { key: "value", label: "reports.columns.quotedValue", kind: "money" },
  { key: "sent", label: "reports.columns.quotationsSent", kind: "number" },
  { key: "converted", label: "reports.columns.quotationsConverted", kind: "number" },
  { key: "convertedValue", kind: "money" },
  { key: "conversionRate", kind: "percent" },
  { key: "avgDaysToConvert", kind: "number" },
  { key: "expiredValue", kind: "money" },
];

function personCells(fold: QuotationFold) {
  return {
    quotations: fold.quotations,
    value: fold.value,
    sent: fold.sent,
    converted: fold.converted,
    convertedValue: fold.convertedValue,
    conversionRate: fold.conversionRate,
    avgDaysToConvert: fold.avgDaysToConvert,
    expiredValue: fold.expiredValue,
  };
}

export const quotationsReport = defineReport({
  key: "quotations",
  params: QuotationParams,
  run: async (input, viewer, clock) => {
    const period = input.period!;
    const facts = await quotationFacts({ from: period.from, to: period.to, locationId: input.locationId }, viewer.scope, clock);
    const all = foldQuotations(facts, clock.currency);
    const notes: ReportNote[] = [{ key: "reports.notes.quotations" }];
    if (all.sent > 0) {
      notes.push({
        key: all.converted > 0 ? "reports.notes.quotationsConversion" : "reports.notes.quotationsNoneConverted",
        values: { rate: all.conversionRate ?? 0, converted: all.converted, sent: all.sent, days: all.avgDaysToConvert ?? 0 },
      });
    }

    if (input.params.groupBy === "salesperson") {
      const byPerson = new Map<string, QuotationFact[]>();
      for (const fact of facts) byPerson.set(fact.personId, [...(byPerson.get(fact.personId) ?? []), fact]);
      const names = await userNames(byPerson.keys());
      const ordered = [...byPerson.entries()]
        .map(([id, own]) => ({ id, name: names.get(id) ?? "", fold: foldQuotations(own, clock.currency) }))
        .sort((a, b) => b.fold.value - a.fold.value || a.name.localeCompare(b.name));
      const rows: ReportRow[] = ordered.slice(0, input.limit).map((person) => ({
        cells: { salesperson: person.name, ...personCells(person.fold) },
        href: `/staff/${person.id}`,
      }));
      notes.push({ key: "reports.notes.quotationsSalesperson" });
      return {
        ...resultFrame("quotations", input, viewer, clock),
        columns: PERSON_COLUMNS,
        rows,
        totals: personCells(all),
        notes,
        totalRows: ordered.length,
      };
    }

    const rows: ReportRow[] = STATUS_ORDER.map((status) => {
      const own = facts.filter((fact) => fact.listStatus === status);
      const fold = foldQuotations(own, clock.currency);
      return {
        cells: { status: `reports.values.quotation_${status}`, quotations: fold.quotations, value: fold.value },
        translate: ["status"],
        ...(fold.quotations === 0 ? { style: "muted" as const } : status === "expired" ? { style: "warning" as const } : {}),
      };
    });
    return {
      ...resultFrame("quotations", input, viewer, clock),
      columns: [
        { key: "status", kind: "text" },
        { key: "quotations", kind: "number" },
        { key: "value", label: "reports.columns.quotedValue", kind: "money" },
      ],
      rows,
      totals: { quotations: all.quotations, value: all.value },
      notes,
      totalRows: rows.length,
    };
  },
});

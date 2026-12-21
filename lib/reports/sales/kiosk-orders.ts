import "server-only";

import * as z from "zod";
import { and, eq, gte, lte } from "drizzle-orm";
import { quantizeToCurrency } from "@/lib/intl/money";
import { effectiveKioskOrderStatus } from "@/lib/kiosk/order-status";
import type { KioskOrderStatus } from "@/lib/kiosk/contracts";
import { getDb } from "@/lib/pg/client";
import { kioskOrders, kiosks, sales } from "@/lib/pg/schema";
import { branchCondition } from "@/lib/reports/report-context";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import type { ReportColumn, ReportNote, ReportRow } from "@/lib/reports/report-types";

/** The current, placement-date cohort facts behind Reports → Sales → Kiosk orders. */
export interface KioskOrderReportFact {
  id: string;
  status: KioskOrderStatus;
  kioskId: string;
  kioskName: string;
  placedAt: Date;
  paidAt: Date | null;
  sale: { id: string; status: "completed" | "voided" | "partially_returned" | "returned"; total: number } | null;
}

export interface KioskOrderReportFold {
  orders: number;
  converted: number;
  conversionRate: number;
  voided: number;
  averageWait: number | null;
  grossOrderValue: number;
  averageOrderValue: number | null;
}

const STATUS_ORDER: readonly KioskOrderStatus[] = ["placed", "paid", "ready", "handed_over", "cancelled", "expired"];

const oneDecimal = (value: number) => Math.round(value * 10) / 10;

function conversionOf(fact: KioskOrderReportFact): boolean {
  // `paidAt` is written only by a fully-paid kiosk checkout. A returned sale
  // remains a conversion; a void is explicitly excluded from rate and value.
  return Boolean(fact.sale && fact.paidAt && fact.sale.status !== "voided");
}

/**
 * Fold one cohort or one breakdown bucket. It is runtime-free so the exact
 * formula is testable without PostgreSQL: estimates never enter this fold.
 */
export function foldKioskOrderFacts(facts: readonly KioskOrderReportFact[], currency: string): KioskOrderReportFold {
  let converted = 0;
  let voided = 0;
  let totalWaitMinutes = 0;
  let grossOrderValue = 0;
  for (const fact of facts) {
    if (fact.sale?.status === "voided") voided += 1;
    if (!conversionOf(fact)) continue;
    converted += 1;
    grossOrderValue += Number(fact.sale!.total) || 0;
    totalWaitMinutes += Math.max(0, fact.paidAt!.getTime() - fact.placedAt.getTime()) / 60_000;
  }
  return {
    orders: facts.length,
    converted,
    conversionRate: facts.length ? oneDecimal((converted / facts.length) * 100) : 0,
    voided,
    averageWait: converted ? oneDecimal(totalWaitMinutes / converted) : null,
    grossOrderValue: quantizeToCurrency(grossOrderValue, currency),
    averageOrderValue: converted ? quantizeToCurrency(grossOrderValue / converted, currency) : null,
  };
}

function reportHour(instant: Date, timezone: string): number {
  const hour = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "2-digit", hourCycle: "h23" })
    .formatToParts(instant)
    .find((part) => part.type === "hour")?.value;
  return Math.max(0, Math.min(23, Number(hour) || 0));
}

function cells(fold: KioskOrderReportFold) {
  return {
    orders: fold.orders,
    converted: fold.converted,
    conversionRate: fold.conversionRate,
    voided: fold.voided,
    averageWait: fold.averageWait,
    grossOrderValue: fold.grossOrderValue,
    averageOrderValue: fold.averageOrderValue,
  };
}

const FIGURE_COLUMNS: ReportColumn[] = [
  { key: "orders", kind: "number" },
  { key: "converted", kind: "number" },
  { key: "conversionRate", kind: "percent" },
  { key: "voided", kind: "number" },
  { key: "averageWait", kind: "number" },
  { key: "grossOrderValue", kind: "money" },
  { key: "averageOrderValue", kind: "money" },
];

const KioskOrderParams = z.object({ groupBy: z.enum(["status", "kiosk", "hour"]).default("status") });

export const kioskOrdersReport = defineReport({
  key: "kiosk-orders",
  params: KioskOrderParams,
  run: async (input, viewer, clock) => {
    const period = input.period!;
    // `businessDate` is saved at placement in the store's timezone. It is the
    // cohort date even when its linked POS sale is settled later.
    const rows = await getDb()
      .select({
        id: kioskOrders._id,
        status: kioskOrders.status,
        kioskId: kioskOrders.kioskId,
        kioskName: kiosks.name,
        placedAt: kioskOrders.placedAt,
        expiresAt: kioskOrders.expiresAt,
        paidAt: kioskOrders.paidAt,
        saleId: sales._id,
        saleStatus: sales.status,
        saleTotal: sales.total,
      })
      .from(kioskOrders)
      .innerJoin(kiosks, eq(kiosks._id, kioskOrders.kioskId))
      // Check both reciprocal fields so a malformed historic record cannot
      // turn an unrelated sale into a conversion.
      .leftJoin(sales, and(eq(sales._id, kioskOrders.saleId), eq(sales.kioskOrderId, kioskOrders._id)))
      .where(
        and(
          gte(kioskOrders.businessDate, period.from),
          lte(kioskOrders.businessDate, period.to),
          branchCondition(viewer.scope, input.locationId, kioskOrders.locationId),
        ),
      );
    const facts: KioskOrderReportFact[] = rows.map((row) => ({
      id: String(row.id),
      status: effectiveKioskOrderStatus(row.status, row.expiresAt, clock.now),
      kioskId: String(row.kioskId),
      kioskName: row.kioskName,
      placedAt: row.placedAt,
      paidAt: row.paidAt,
      sale: row.saleId && row.saleStatus
        ? { id: String(row.saleId), status: row.saleStatus, total: Number(row.saleTotal) || 0 }
        : null,
    }));
    const totals = cells(foldKioskOrderFacts(facts, clock.currency));
    const notes: ReportNote[] = [
      { key: "reports.notes.kioskOrders" },
      { key: "reports.notes.kioskOrdersGross" },
    ];

    if (input.params.groupBy === "kiosk") {
      const buckets = new Map<string, { name: string; facts: KioskOrderReportFact[] }>();
      for (const fact of facts) {
        const bucket = buckets.get(fact.kioskId) ?? { name: fact.kioskName, facts: [] };
        bucket.facts.push(fact);
        buckets.set(fact.kioskId, bucket);
      }
      const ordered = [...buckets.entries()]
        .map(([id, bucket]) => ({ id, ...bucket, fold: foldKioskOrderFacts(bucket.facts, clock.currency) }))
        .sort((a, b) => b.fold.orders - a.fold.orders || a.name.localeCompare(b.name));
      const reportRows: ReportRow[] = ordered.slice(0, input.limit).map((bucket) => ({ cells: { kiosk: bucket.name, ...cells(bucket.fold) } }));
      return {
        ...resultFrame("kiosk-orders", input, viewer, clock),
        columns: [{ key: "kiosk", kind: "text" }, ...FIGURE_COLUMNS],
        rows: reportRows,
        totals,
        notes,
        totalRows: ordered.length,
      };
    }

    if (input.params.groupBy === "hour") {
      const buckets = new Map<number, KioskOrderReportFact[]>();
      for (const fact of facts) {
        const hour = reportHour(fact.placedAt, clock.timezone);
        buckets.set(hour, [...(buckets.get(hour) ?? []), fact]);
      }
      const reportRows: ReportRow[] = Array.from({ length: 24 }, (_, hour) => {
        const fold = foldKioskOrderFacts(buckets.get(hour) ?? [], clock.currency);
        return { cells: { hour, ...cells(fold) }, ...(fold.orders === 0 ? { style: "muted" as const } : {}) };
      });
      notes.push({ key: "reports.notes.hours", values: { timezone: clock.timezone } });
      return {
        ...resultFrame("kiosk-orders", input, viewer, clock),
        columns: [{ key: "hour", kind: "hour" }, ...FIGURE_COLUMNS],
        rows: reportRows,
        totals,
        notes,
        totalRows: reportRows.length,
      };
    }

    const reportRows: ReportRow[] = STATUS_ORDER.map((status) => {
      const fold = foldKioskOrderFacts(facts.filter((fact) => fact.status === status), clock.currency);
      return {
        cells: { status: `reports.values.kiosk_${status}`, ...cells(fold) },
        translate: ["status"],
        ...(fold.orders === 0 ? { style: "muted" as const } : status === "expired" || status === "cancelled" ? { style: "warning" as const } : {}),
      };
    });
    return {
      ...resultFrame("kiosk-orders", input, viewer, clock),
      columns: [{ key: "status", kind: "text" }, ...FIGURE_COLUMNS],
      rows: reportRows,
      totals,
      notes,
      totalRows: reportRows.length,
    };
  },
});

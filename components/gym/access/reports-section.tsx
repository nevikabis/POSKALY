"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { FilterField } from "@/components/common/filters-bar";
import { ReportChoice, ReportToolbar } from "@/components/common/report-toolbar";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { useDayLabel } from "@/components/common/use-day-label";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { gymGet, todayLocal, useBranches } from "@/lib/gym/gym-api";
import { TableFrame } from "@/components/common/table-frame";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

// Gym & Club fixes (D19): and the member reports (active, ending soon, renewed and not renewed in the period).
const REPORTS = ["attendance", "peakHours", "absent", "classFill", "facilities", "equipment", "guests", "events", "activeMembers", "endingSoon", "renewed", "notRenewed"] as const;
type ReportKey = (typeof REPORTS)[number];
const MEMBER_KINDS: Partial<Record<ReportKey, string>> = { activeMembers: "active", endingSoon: "ending", renewed: "renewed", notRenewed: "notRenewed" };
const PATHS: Readonly<Record<ReportKey, string>> = {
  activeMembers: "/access/reports/members",
  endingSoon: "/access/reports/members",
  renewed: "/access/reports/members",
  notRenewed: "/access/reports/members",
  attendance: "/access/reports/attendance",
  peakHours: "/access/reports/peak-hours",
  absent: "/access/reports/absent",
  classFill: "/access/reports/class-fill",
  facilities: "/access/reports/facilities",
  equipment: "/access/reports/equipment",
  guests: "/access/reports/guests",
  events: "/access/reports/events",
};

type Row = Record<string, unknown>;
type Answer = Record<string, unknown> & { totals?: Row };

/** Columns and totals that are amounts of money: shown with the shop's currency. */
const MONEY_KEYS: ReadonlySet<string> = new Set(["maintenanceCost", "feesPaid", "feesDue"]);

const daysAgo = (days: number): string => {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};

/** A plain table of rows by the columns asked for (a value that is an object shows its name). */
function Table({ rows, columns, label, money }: { rows: Row[]; columns: readonly string[]; label: (column: string) => string; money: (amount: number) => string }) {
  const dayLabel = useDayLabel();
  if (rows.length === 0) return null;
  const show = (value: unknown, column: string) => {
    if (value === null || value === undefined) return "";
    if (MONEY_KEYS.has(column) && !Number.isNaN(Number(value))) return money(Number(value));
    if (column === "day" && typeof value === "string") return dayLabel(value);
    return typeof value === "object" ? String((value as { name?: unknown }).name ?? "") : String(value);
  };
  return (
    <TableFrame>
      <TableHeader>
        <TableRow>{columns.map((column) => <TableHead key={column}>{label(column)}</TableHead>)}</TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row, index) => (
          <TableRow key={String(row.id ?? row.day ?? row.customerId ?? row.hour ?? index)}>
            {columns.map((column) => <TableCell key={column}>{show(row[column], column)}</TableCell>)}
          </TableRow>
        ))}
      </TableBody>
    </TableFrame>
  );
}

/**
 * BT Wave 2 G2 Gym & Club (D-782, 09 "Facility, locker and reports"): the gym's reports from the entry log and its tables:
 * daily attendance, peak hours (an hour bar per hour of the day), absent members (no visit in N days), class fill, facility
 * and locker use, equipment down and maintenance cost, guests and events. A period of up to 92 days and a branch.
 */
export function ReportsSection() {
  const t = useTranslations("gym.access.reports");
  const branches = useBranches();
  const money = useCurrencyFormatter();
  const [report, setReport] = useState<ReportKey>("attendance");
  // Gym & Club fixes (D19): the reports hub's "Gym and club" links open a report by `?report=`.
  useEffect(() => {
    const asked = new URLSearchParams(window.location.search).get("report");
    if (asked && (REPORTS as readonly string[]).includes(asked)) setReport(asked as ReportKey);
  }, []);
  const [query, setQuery] = useState({ fromDay: daysAgo(29), toDay: todayLocal(), locationId: "", days: "14" });
  const [answer, setAnswer] = useState<Answer | null>(null);

  const load = useCallback(async () => {
    setAnswer(null);
    try {
      const params =
        report === "absent"
          ? { days: query.days, locationId: query.locationId || undefined }
          : { fromDay: query.fromDay, toDay: query.toDay, locationId: query.locationId || undefined, ...(MEMBER_KINDS[report] ? { kind: MEMBER_KINDS[report] } : {}) };
      setAnswer(await gymGet<Answer>(PATHS[report], params));
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [report, query, t]);
  useEffect(() => void load(), [load]);

  const label = (column: string) => t(`columns.${column}`);
  const list = (key: string) => (Array.isArray(answer?.[key]) ? (answer![key] as Row[]) : []);
  const totals = answer?.totals ?? (report === "facilities" ? (answer?.lockers as Row | undefined) : undefined);
  const hours = report === "peakHours" ? list("hours") : [];
  const busiest = Math.max(1, ...hours.map((row) => Number(row.visits ?? 0)));

  return (
    <section className="space-y-4" data-testid="gym-access-reports">
      <ReportToolbar label={t("report")}>
        <ReportChoice label={t("report")} value={report} options={REPORTS.map((key) => ({ value: key, label: t(`names.${key}`) }))} onChange={(value) => setReport(value as ReportKey)} />
        {branches.length > 1 ? (
          <ReportChoice label={t("branch")} value={query.locationId} options={[{ value: "", label: t("allBranches") }, ...branches.map((row) => ({ value: row.id, label: row.name }))]} onChange={(value) => setQuery({ ...query, locationId: value })} />
        ) : null}
        {report === "absent" ? (
          <FilterField id="gym-report-days" label={t("daysAway")}><Input id="gym-report-days" className="w-28" type="number" min={1} max={365} value={query.days} onChange={(event) => setQuery({ ...query, days: event.target.value })} /></FilterField>
        ) : (
          <>
            <FilterField id="gym-report-from" label={t("fromDay")}><DateField id="gym-report-from" value={query.fromDay} onChange={(value) => setQuery({ ...query, fromDay: value })} /></FilterField>
            <FilterField id="gym-report-to" label={t("toDay")}><DateField id="gym-report-to" value={query.toDay} onChange={(value) => setQuery({ ...query, toDay: value })} /></FilterField>
          </>
        )}
      </ReportToolbar>

      {totals ? (
        <StatStrip data-testid="gym-report-totals">
          {Object.entries(totals).map(([key, value]) => (
            <StatStripCell key={key} label={label(key)} value={value === null ? "–" : MONEY_KEYS.has(key) && !Number.isNaN(Number(value)) ? money(Number(value)) : String(value)} />
          ))}
        </StatStrip>
      ) : null}

      {report === "attendance" ? <Table rows={list("days")} columns={["day", "visits", "people", "guests", "denied", "averageMinutes"]} label={label} money={money} /> : null}
      {report === "peakHours" ? (
        <div className="space-y-1" data-testid="gym-peak-hours">
          {hours.map((row) => (
            <div key={String(row.hour)} className="flex items-center gap-2 text-small">
              <span className="w-12 text-ink-3">{String(row.hour).padStart(2, "0")}:00</span>
              <div className="h-3 rounded-control bg-action" style={{ width: `${(Number(row.visits ?? 0) / busiest) * 100}%`, minWidth: Number(row.visits) > 0 ? 4 : 0 }} />
              <span>{String(row.visits)}</span>
            </div>
          ))}
        </div>
      ) : null}
      {report === "absent" ? <Table rows={list("members")} columns={["name", "memberNo", "phone", "lastVisitDay", "daysAway", "planName", "endsOn"]} label={label} money={money} /> : null}
      {report === "classFill" ? (
        <>
          <Table rows={list("classes")} columns={["name", "sessions", "booked", "places", "attended", "fill"]} label={label} money={money} />
          <Table rows={list("events")} columns={["name", "code", "capacity", "registered", "attended", "fill"]} label={label} money={money} />
        </>
      ) : null}
      {report === "facilities" ? <Table rows={list("facilities")} columns={["name", "visits", "people", "averageMinutes", "refusedFull", "refusedClosed", "insideNow"]} label={label} money={money} /> : null}
      {report === "equipment" ? <Table rows={list("assets")} columns={["name", "facilityName", "downNow", "ticketsOpened", "ticketsUnderWarranty", "maintenanceCost", "hoursDown", "nextDueDay"]} label={label} money={money} /> : null}
      {report === "guests" ? (
        <>
          <Table rows={list("topHosts")} columns={["name", "passes"]} label={label} money={money} />
          <Table rows={list("days")} columns={["day", "passes"]} label={label} money={money} />
        </>
      ) : null}
      {MEMBER_KINDS[report] ? <Table rows={list("members")} columns={["name", "memberNo", "phone", "planName", "startsOn", "endsOn"]} label={label} money={money} /> : null}
      {report === "events" ? <Table rows={list("events")} columns={["name", "code", "capacity", "registered", "attended", "noShows", "feesPaid", "feesDue"]} label={label} money={money} /> : null}
    </section>
  );
}

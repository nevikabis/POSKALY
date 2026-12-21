"use client";

import { useCallback, useEffect, useState } from "react";
import { BarChart3 } from "@/components/icons/i/bar-chart-3";
import { DateField } from "@/components/ui/date-field";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { describeApiError } from "@/lib/api/client";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { getReport } from "./appointments-client";
import { addDays, fromLocal, num, todayIn, useSay } from "./format";
import { PageShell } from "@/components/common/page-shell";

type Name = "utilisation" | "no-shows" | "people" | "lead-time";
interface Utilisation { utilisation: number | null; bookedHours: number; openHours: number; idleHours: number; rows: Array<{ employeeId: string; name: string; openHours: number; bookedHours: number; utilisation: number | null; appointments: number }> }
interface NoShows { noShowRate: number | null; noShows: number; lateCancellations: number; depositsKept: string; byWeek: Array<{ weekStart: string; appointments: number; noShows: number; rate: number | null }>; repeat: Array<{ customerId: string; name: string; appointments: number; noShows: number; lateCancellations: number; depositsKept: string }> }
interface People { revenue: string; appointments: number; average: string; commission: string; rows: Array<{ employeeId: string; name: string; appointments: number; revenue: string; average: string; commission: string }> }
interface LeadTime { averageDays: number | null; sameDay: number; bookedOnline: number; buckets: Array<{ bucket: string; count: number }>; byService: Array<{ productId: string; name: string; appointments: number; averageDays: number | null }> }

const pct = (value: number | null) => (value === null ? "–" : `${(value * 100).toFixed(1)}%`);

/** A ranked bar: label, a bar of the share of the largest value, the figure (also in the table below: P-charts keep a table view). */
function Bars({ rows }: { rows: Array<{ label: string; value: number; text: string }> }) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  return (
    <ul className="space-y-2" role="list">
      {rows.map((row) => (
        <li key={row.label} className="grid grid-cols-[140px_1fr_90px] items-center gap-3 text-small">
          <span className="truncate text-ink-2">{row.label}</span>
          <span className="h-2 overflow-hidden rounded-full bg-subtle" aria-hidden><span className="block h-full rounded-full bg-action" style={{ width: `${(row.value / max) * 100}%` }} /></span>
          <span className="text-end tabular-nums text-ink">{row.text}</span>
        </li>
      ))}
    </ul>
  );
}

/** A report table's figure cell: right-aligned, tabular digits. */
function Cell({ children }: { children: React.ReactNode }) {
  return <TableCell className="text-end tabular-nums">{children}</TableCell>;
}

/**
 * SV13 Appointment reports (A5): utilisation, no-shows, people (revenue and commission), lead time. One period control, a stat
 * strip whose first cell is the key figure, a ranked-bars card and a table. Needs `appointments.manage`.
 */
export function ReportsPage({ zone }: { zone: string }) {
  const say = useSay();
  const fp = useCurrencyFormatter();
  const [tab, setTab] = useState<Name>("utilisation");
  const [from, setFrom] = useState(() => addDays(todayIn(zone), -29));
  const [to, setTo] = useState(() => todayIn(zone));
  const [data, setData] = useState<unknown>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const load = useCallback(() => {
    setData(null);
    setFailed(null);
    getReport<unknown>(tab, { from: fromLocal(`${from}T00:00`, zone), to: fromLocal(`${addDays(to, 1)}T00:00`, zone) }).then(setData).catch((caught) => setFailed(describeApiError(caught, say("reports.loadFailed", "Could not load the report"))));
  }, [tab, from, to, zone, say]);
  useEffect(() => load(), [load]);

  const header = (cols: string[]) => <TableHeader><TableRow>{cols.map((col, index) => <TableHead key={col} className={index === 0 ? "" : "text-end"}>{col}</TableHead>)}</TableRow></TableHeader>;
  const empty = <EmptyState kind="empty" icon={<BarChart3 />} title={say("reports.empty", "No appointments in this period")} description={say("reports.emptyHelp", "Change the period.")} />;

  let body: React.ReactNode = null;
  if (data) {
    if (tab === "utilisation") {
      const d = data as Utilisation;
      body = d.rows.length === 0 ? empty : (
        <>
          <StatStrip><StatStripCell label={say("reports.utilisation", "Utilisation")} value={pct(d.utilisation)} strong /><StatStripCell label={say("reports.booked", "Booked hours")} value={d.bookedHours.toFixed(1)} /><StatStripCell label={say("reports.open", "Open hours")} value={d.openHours.toFixed(1)} /><StatStripCell label={say("reports.idle", "Idle hours")} value={d.idleHours.toFixed(1)} /></StatStrip>
          <Card><Bars rows={[...d.rows].sort((a, b) => (b.utilisation ?? 0) - (a.utilisation ?? 0)).map((row) => ({ label: row.name, value: row.utilisation ?? 0, text: pct(row.utilisation) }))} /></Card>
          <TableFrame tableClassName="min-w-[600px]">{header([say("reports.person", "Person"), say("reports.openH", "Open h"), say("reports.bookedH", "Booked h"), say("reports.utilisation", "Utilisation"), say("reports.appointments", "Appointments")])}<TableBody>{d.rows.map((row) => <TableRow key={row.employeeId}><TableCell>{row.name}</TableCell><Cell>{row.openHours.toFixed(1)}</Cell><Cell>{row.bookedHours.toFixed(1)}</Cell><Cell>{pct(row.utilisation)}</Cell><Cell>{row.appointments}</Cell></TableRow>)}</TableBody></TableFrame>
        </>
      );
    } else if (tab === "no-shows") {
      const d = data as NoShows;
      body = d.byWeek.length === 0 && d.repeat.length === 0 ? empty : (
        <>
          <StatStrip><StatStripCell label={say("reports.noShowRate", "No-show rate")} value={pct(d.noShowRate)} strong /><StatStripCell label={say("reports.noShows", "No-shows")} value={d.noShows} /><StatStripCell label={say("reports.lateCancel", "Late cancellations")} value={d.lateCancellations} /><StatStripCell label={say("reports.depositsKept", "Deposits kept")} value={fp(num(d.depositsKept))} /></StatStrip>
          <Card><Bars rows={d.byWeek.map((row) => ({ label: row.weekStart, value: row.rate ?? 0, text: pct(row.rate) }))} /></Card>
          <TableFrame tableClassName="min-w-[640px]">{header([say("reports.repeatNoShows", "Repeat no-shows"), say("reports.appointments", "Appointments"), say("reports.noShows", "No-shows"), say("reports.lateCancel", "Late cancellations"), say("reports.depositsKept", "Deposits kept")])}<TableBody>{d.repeat.map((row) => <TableRow key={row.customerId}><TableCell>{row.name}</TableCell><Cell>{row.appointments}</Cell><Cell>{row.noShows}</Cell><Cell>{row.lateCancellations}</Cell><Cell>{fp(num(row.depositsKept))}</Cell></TableRow>)}</TableBody></TableFrame>
        </>
      );
    } else if (tab === "people") {
      const d = data as People;
      body = d.rows.length === 0 ? empty : (
        <>
          <StatStrip><StatStripCell label={say("reports.revenue", "Revenue")} value={fp(num(d.revenue))} strong /><StatStripCell label={say("reports.appointments", "Appointments")} value={d.appointments} /><StatStripCell label={say("reports.average", "Average")} value={fp(num(d.average))} /><StatStripCell label={say("reports.commission", "Commission")} value={fp(num(d.commission))} /></StatStrip>
          <Card><Bars rows={[...d.rows].sort((a, b) => num(b.revenue) - num(a.revenue)).map((row) => ({ label: row.name, value: num(row.revenue), text: fp(num(row.revenue)) }))} /></Card>
          <TableFrame tableClassName="min-w-[640px]">{header([say("reports.person", "Person"), say("reports.appointments", "Appointments"), say("reports.revenue", "Revenue"), say("reports.average", "Average"), say("reports.commission", "Commission")])}<TableBody>{d.rows.map((row) => <TableRow key={row.employeeId}><TableCell>{row.name}</TableCell><Cell>{row.appointments}</Cell><Cell>{fp(num(row.revenue))}</Cell><Cell>{fp(num(row.average))}</Cell><Cell>{fp(num(row.commission))}</Cell></TableRow>)}<TableRow className="font-semibold"><TableCell>{say("reports.total", "Total")}</TableCell><Cell>{d.appointments}</Cell><Cell>{fp(num(d.revenue))}</Cell><Cell>{fp(num(d.average))}</Cell><Cell>{fp(num(d.commission))}</Cell></TableRow></TableBody></TableFrame>
        </>
      );
    } else {
      const d = data as LeadTime;
      const words: Record<string, string> = { same_day: say("reports.sameDay", "Same day"), "1_2_days": "1–2", "3_7_days": "3–7", "8_30_days": "8–30", over_30_days: "30+" };
      body = d.byService.length === 0 && d.buckets.every((bucket) => bucket.count === 0) ? empty : (
        <>
          <StatStrip><StatStripCell label={say("reports.avgLead", "Average lead time")} value={d.averageDays === null ? "–" : say("reports.days", "{n} days", { n: d.averageDays.toFixed(1) })} strong /><StatStripCell label={say("reports.sameDay", "Same day")} value={d.sameDay} /><StatStripCell label={say("reports.online", "Booked online")} value={d.bookedOnline} /></StatStrip>
          <Card><Bars rows={d.buckets.map((bucket) => ({ label: words[bucket.bucket] ?? bucket.bucket, value: bucket.count, text: String(bucket.count) }))} /></Card>
          <TableFrame tableClassName="min-w-[480px]">{header([say("list.col.service", "Service"), say("reports.appointments", "Appointments"), say("reports.avgLead", "Average lead time")])}<TableBody>{d.byService.map((row) => <TableRow key={row.productId}><TableCell>{row.name}</TableCell><Cell>{row.appointments}</Cell><Cell>{row.averageDays === null ? "–" : row.averageDays.toFixed(1)}</Cell></TableRow>)}</TableBody></TableFrame>
        </>
      );
    }
  }

  return (
    <PageShell data-testid="appointments-reports">
      <PageHeader title={say("reports.title", "Appointment reports")} />
      <Tabs value={tab} onValueChange={(value) => setTab(value as Name)}>
        <UnderlineTabsList>
          <UnderlineTabsTrigger value="utilisation">{say("reports.tabUtilisation", "Utilisation")}</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="no-shows">{say("reports.tabNoShows", "No-shows")}</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="people">{say("reports.tabPeople", "People")}</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="lead-time">{say("reports.tabLead", "Lead time")}</UnderlineTabsTrigger>
        </UnderlineTabsList>
      </Tabs>
      <div className="flex flex-wrap items-center gap-2"><div className="w-44"><DateField value={from} onChange={(value) => value && setFrom(value)} /></div><span className="text-ink-3">–</span><div className="w-44"><DateField value={to} onChange={(value) => value && setTo(value)} /></div></div>
      {failed ? <EmptyState kind="error" title={failed} onRetry={load} retryLabel={say("common.retry", "Retry")} /> : data === null ? <div className="space-y-3" aria-busy="true"><Skeleton className="h-20 w-full" /><Skeleton className="h-48 w-full" /><Skeleton className="h-32 w-full" /></div> : <div className="space-y-6">{body}</div>}
    </PageShell>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return <div className="rounded-card border border-border bg-card p-5 shadow-card">{children}</div>;
}

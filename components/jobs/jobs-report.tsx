"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Wrench } from "@/components/icons/i/wrench";
import { Skeleton } from "@/components/ui/skeleton";
import { DateField } from "@/components/ui/date-field";
import { NativeSelect } from "@/components/ui/native-select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/common/empty-state";
import { FilterField, FiltersBar } from "@/components/common/filters-bar";
import { PageHeader } from "@/components/common/page-header";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame, TOTAL_ROW } from "@/components/common/table-frame";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { getReport, type JobsReport, type Priority } from "./jobs-client";
import { StaffSelect } from "./job-pickers";
import { num } from "./jobs-format";
import { PageShell } from "@/components/common/page-shell";

type Load = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; report: JobsReport };

const dayInput = (date: Date) => date.toISOString().slice(0, 10);

/** The turnaround by week as a line with the service level as a red dashed target (DESIGN §4.11); drawn inline, no chart package. */
function TurnaroundChart({ weeks, target, label }: { weeks: JobsReport["weeks"]; target: number; label: string }) {
  const width = 640;
  const height = 180;
  const pad = 28;
  const max = Math.max(target, ...weeks.map((w) => w.averageDays), 1) * 1.15;
  const x = (i: number) => pad + (weeks.length <= 1 ? (width - 2 * pad) / 2 : (i * (width - 2 * pad)) / (weeks.length - 1));
  const y = (v: number) => height - pad - (v / max) * (height - 2 * pad);
  const path = weeks.map((w, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(w.averageDays).toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} className="h-44 w-full">
      <line x1={pad} x2={width - pad} y1={y(target)} y2={y(target)} stroke="var(--status-danger-ink)" strokeWidth="1.5" strokeDasharray="6 4" />
      <line x1={pad} x2={width - pad} y1={height - pad} y2={height - pad} stroke="var(--border)" />
      <path d={path} fill="none" stroke="var(--action)" strokeWidth="2" />
      {weeks.map((w, i) => (
        <circle key={w.weekStart} cx={x(i)} cy={y(w.averageDays)} r="3.5" fill="var(--action)">
          <title>{`${w.weekStart}: ${w.averageDays}`}</title>
        </circle>
      ))}
      {weeks.map((w, i) => (i % Math.ceil(weeks.length / 6 || 1) === 0 ? <text key={w.weekStart} x={x(i)} y={height - 8} textAnchor="middle" fontSize="10" fill="var(--ink-3)">{w.weekStart.slice(5)}</text> : null))}
    </svg>
  );
}

/**
 * SV23 Jobs report (`/jobs/reports`), archetype A5: service levels met, turnaround and each technician's work for jobs collected
 * in the period. Strip (On time is the key figure), the turnaround by week against the service level, and a table per technician
 * with a totals row. Needs `jobs.manage`.
 */
export function JobsReportPage() {
  const tSafe = useFallbackTranslator(useTranslations());
  const fp = useCurrencyFormatter();
  const [from, setFrom] = useState(() => dayInput(new Date(Date.now() - 30 * 86_400_000)));
  const [to, setTo] = useState(() => dayInput(new Date()));
  const [technician, setTechnician] = useState("");
  const [priority, setPriority] = useState<Priority | "">("");
  const [load, setLoad] = useState<Load>({ state: "loading" });

  const reload = useCallback(() => {
    setLoad({ state: "loading" });
    getReport({ from: new Date(`${from}T00:00:00`).toISOString(), to: new Date(`${to}T23:59:59`).toISOString(), ...(technician ? { technicianId: technician } : {}), ...(priority ? { priority } : {}) })
      .then((report) => setLoad({ state: "ready", report }))
      .catch((error) => setLoad({ state: "error", message: describeApiError(error, tSafe("cg3Jobs.loadFailed", "Could not load this")) }));
  }, [from, to, technician, priority, tSafe]);
  useEffect(reload, [reload]);

  const percent = (value: number | null) => (value === null ? "–" : `${value}%`);
  const days = (value: number | null) => (value === null ? "–" : tSafe("cg3Jobs.report.days", "{n} days", { n: value }));

  return (
    <PageShell data-testid="jobs-report">
      <PageHeader title={tSafe("cg3Jobs.report.title", "Jobs report")} description={tSafe("cg3Jobs.report.help", "Service levels met, turnaround and each technician's work.")} />
      <FiltersBar>
        <FilterField id="jobs-report-from" label={tSafe("cg3Jobs.report.from", "From")}>
          <DateField id="jobs-report-from" value={from} disableAfter={new Date(`${to}T00:00:00`)} onChange={(value) => value && setFrom(value)} />
        </FilterField>
        <FilterField id="jobs-report-to" label={tSafe("cg3Jobs.report.to", "To")}>
          <DateField id="jobs-report-to" value={to} disableBefore={new Date(`${from}T00:00:00`)} onChange={(value) => value && setTo(value)} />
        </FilterField>
        <StaffSelect value={technician} onChange={setTechnician} optionalLabel={tSafe("cg3Jobs.filter.technician", "Technician")} />
        <NativeSelect value={priority} onChange={(event) => setPriority(event.target.value as Priority | "")} aria-label={tSafe("cg3Jobs.filter.priority", "Priority")}>
          <option value="">{tSafe("cg3Jobs.filter.priority", "Priority")}</option>
          <option value="urgent">{tSafe("cg3Jobs.priority.urgent", "Urgent")}</option>
          <option value="high">{tSafe("cg3Jobs.priority.high", "High")}</option>
          <option value="normal">{tSafe("cg3Jobs.priority.normal", "Normal")}</option>
        </NativeSelect>
      </FiltersBar>

      {load.state === "loading" ? (
        <div className="space-y-3" aria-busy="true">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-52 w-full" />
        </div>
      ) : load.state === "error" ? (
        <EmptyState kind="error" title={tSafe("cg3Jobs.errorTitle", "Could not load this")} description={load.message} onRetry={reload} retryLabel={tSafe("cg3Jobs.retry", "Try again")} />
      ) : load.report.closed === 0 ? (
        <EmptyState kind="empty" icon={<Wrench />} title={tSafe("cg3Jobs.report.none", "No jobs closed in this period")} />
      ) : (
        <>
          <StatStrip>
            <StatStripCell strong label={tSafe("cg3Jobs.report.onTime", "On time")} value={percent(load.report.onTimePercent)} />
            <StatStripCell label={tSafe("cg3Jobs.report.closed", "Jobs closed")} value={String(load.report.closed)} />
            <StatStripCell label={tSafe("cg3Jobs.report.turnaround", "Average turnaround")} value={days(load.report.averageTurnaroundDays)} />
            <StatStripCell label={tSafe("cg3Jobs.report.breached", "Breached")} value={String(load.report.breached)} />
          </StatStrip>
          <section className="space-y-2 rounded-card border border-border bg-card p-5 shadow-card">
            <h2 className="text-title-2">{tSafe("cg3Jobs.report.byWeek", "Turnaround by week")}</h2>
            <TurnaroundChart weeks={load.report.weeks} target={load.report.serviceLevelDays} label={tSafe("cg3Jobs.report.chartLabel", "Average days to close each week, against the service level of {n} days", { n: load.report.serviceLevelDays })} />
            <p className="text-small text-ink-2">{tSafe("cg3Jobs.report.target", "Dashed line: the service level, {n} days.", { n: load.report.serviceLevelDays })}</p>
          </section>
          <TableFrame tableClassName="min-w-[860px]">
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("cg3Jobs.col.technician", "Technician")}</TableHead>
                <TableHead className="text-end">{tSafe("cg3Jobs.report.jobs", "Jobs")}</TableHead>
                <TableHead className="text-end">{tSafe("cg3Jobs.report.onTime", "On time")}</TableHead>
                <TableHead className="text-end">{tSafe("cg3Jobs.report.turnaround", "Average turnaround")}</TableHead>
                <TableHead className="text-end">{tSafe("cg3Jobs.report.hours", "Hours logged")}</TableHead>
                <TableHead className="text-end">{tSafe("cg3Jobs.work.labour", "Labour")}</TableHead>
                <TableHead className="text-end">{tSafe("cg3Jobs.work.parts", "Parts")}</TableHead>
                <TableHead className="text-end">{tSafe("cg3Jobs.report.commission", "Commission")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {load.report.technicians.map((row) => (
                <TableRow key={row.technicianId ?? "none"}>
                  <TableCell>{row.name}</TableCell>
                  <TableCell className="text-end tabular-nums">{row.jobs}</TableCell>
                  <TableCell className="text-end tabular-nums">{percent(row.onTimePercent)}</TableCell>
                  <TableCell className="text-end tabular-nums">{days(row.averageTurnaroundDays)}</TableCell>
                  <TableCell className="text-end tabular-nums">{row.hoursLogged}</TableCell>
                  <TableCell className="text-end tabular-nums">{fp(num(row.labour))}</TableCell>
                  <TableCell className="text-end tabular-nums">{fp(num(row.parts))}</TableCell>
                  <TableCell className="text-end tabular-nums">{row.commission === null ? "–" : fp(num(row.commission))}</TableCell>
                </TableRow>
              ))}
              <TableRow className={TOTAL_ROW}>
                <TableCell>{tSafe("cg3Jobs.report.totals", "Total")}</TableCell>
                <TableCell className="text-end tabular-nums">{load.report.closed}</TableCell>
                <TableCell className="text-end tabular-nums">{percent(load.report.onTimePercent)}</TableCell>
                <TableCell className="text-end tabular-nums">{days(load.report.averageTurnaroundDays)}</TableCell>
                <TableCell className="text-end tabular-nums">{load.report.technicians.reduce((s, r) => s + r.hoursLogged, 0).toFixed(1)}</TableCell>
                <TableCell className="text-end tabular-nums">{fp(load.report.technicians.reduce((s, r) => s + num(r.labour), 0))}</TableCell>
                <TableCell className="text-end tabular-nums">{fp(load.report.technicians.reduce((s, r) => s + num(r.parts), 0))}</TableCell>
                <TableCell />
              </TableRow>
            </TableBody>
          </TableFrame>
        </>
      )}
    </PageShell>
  );
}

"use client";

import * as React from "react";
import { Ban } from "@/components/icons/i/ban";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { CircleAlert } from "@/components/icons/filled/circle-alert";
import { CircleCheck } from "@/components/icons/filled/circle-check";
import { CircleDashed } from "@/components/icons/i/circle-dashed";
import { CircleMinus } from "@/components/icons/i/circle-minus";
import { Clock } from "@/components/icons/filled/clock";
import { EllipsisVertical } from "@/components/icons/i/ellipsis-vertical";
import { cn } from "@/lib/utils";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { StatStrip, StatStripCell, StatStripSkeleton } from "@/components/common/stat-strip";
import { STATUS_CLASSES, type StatusEntry } from "@/lib/status-registry";
import { StatusMark } from "./status-mark";
import { useKitText } from "./kit-text";
import type { PatternState } from "./types";

/** The seven line states every schedule domain maps onto (KIT K2). */
export const SCHEDULE_LINE_STATES = {
  upcoming: { family: "neutral", icon: CalendarClock, labelKey: "cg3Kit.schedule.upcoming" },
  due: { family: "info", icon: Clock, labelKey: "cg3Kit.schedule.due" },
  part_paid: { family: "warning", icon: CircleDashed, labelKey: "cg3Kit.schedule.partPaid" },
  paid: { family: "success", icon: CircleCheck, labelKey: "cg3Kit.schedule.paid" },
  late: { family: "danger", icon: CircleAlert, labelKey: "cg3Kit.schedule.late" },
  waived: { family: "neutral", icon: CircleMinus, labelKey: "cg3Kit.schedule.waived" },
  written_off: { family: "neutral", icon: Ban, labelKey: "cg3Kit.schedule.writtenOff" },
} as const satisfies Record<string, StatusEntry>;
export type ScheduleLineState = keyof typeof SCHEDULE_LINE_STATES;

export interface ScheduleLine {
  id: string;
  number: number;
  /** Display strings: a pattern never formats or adds money. */
  dueDate: string;
  /** "in 5 days" or "12 days late". */
  dueNote?: string;
  amount: string;
  paid: string;
  balance: string;
  state: ScheduleLineState;
  /** Days late, for the status detail. */
  daysLate?: number;
  paidOn?: string;
  method?: string;
  /** Subscription: "1–31 Dec". */
  period?: string;
  /** Subscription invoice or payable bill reference. */
  reference?: string;
  /** The next line to fall due carries the "Next" pill. */
  next?: boolean;
  fees?: { id: string; label: string; amount: string }[];
  /** A line of a rescheduled plan: shown only behind "Show earlier schedule". */
  superseded?: boolean;
}

export interface ScheduleSummary {
  total: string;
  paid: string;
  balance: string;
  nextDue: string;
  /** Shares of the whole for the bar (numbers from the page); the rest is the remainder. */
  mix?: { paid: number; partPaid: number; late: number; rest: number };
  /** "Total 24,000 · Paid 6,000" legend sentences, from the page. */
  legend?: string;
}

export interface ScheduleRowAction {
  id: string;
  label: string;
  /** Up to two primary actions show on hover; the rest sit in the menu. */
  primary?: boolean;
  onSelect: (line: ScheduleLine) => void;
}

export interface ScheduleTotals {
  amount: string;
  paid: string;
  balance: string;
}

/** Dated lines with paid, due and late status: installments, subscription invoices and supplier schedules (K2). */
export function ScheduleTable({
  kind = "installment",
  lines,
  summary,
  totals,
  selectable = false,
  selected,
  onSelect,
  selectionNote,
  bulkAction,
  rowActions,
  empty,
  state = "ready",
  onRetry,
}: {
  kind?: "installment" | "subscription" | "payable";
  lines: ScheduleLine[];
  summary?: ScheduleSummary;
  totals?: ScheduleTotals;
  selectable?: boolean;
  selected?: readonly string[];
  onSelect?: (ids: string[]) => void;
  /** "3 lines · Br 3,750.00": the sum comes from the page. */
  selectionNote?: string;
  bulkAction?: React.ReactNode;
  rowActions?: (line: ScheduleLine) => ScheduleRowAction[];
  /** The page's EmptyState for "nothing yet". */
  empty?: React.ReactNode;
  state?: PatternState;
  onRetry?: () => void;
}) {
  const k = useKitText();
  const [showEarlier, setShowEarlier] = React.useState(false);

  if (state === "loading") {
    return (
      <div data-slot="schedule-table" data-state="loading" className="space-y-4">
        <StatStripSkeleton items={4} />
        <div className="rounded-card border border-border bg-card p-4 shadow-card">
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="my-2 h-7 w-full" />
          ))}
        </div>
      </div>
    );
  }
  if (state === "error") {
    return (
      <div data-slot="schedule-table" data-state="error" role="alert" className="flex items-center justify-between gap-3 rounded-card border border-status-danger-line bg-status-danger-soft p-4 text-small text-status-danger-ink">
        <span>{k("schedule.error")}</span>
        {onRetry ? (
          <Button variant="secondary" size="sm" onClick={onRetry}>
            {k("common.retry")}
          </Button>
        ) : null}
      </div>
    );
  }
  if (state === "forbidden") return <div data-slot="schedule-table" data-state="forbidden">{empty}</div>;

  const live = lines.filter((line) => !line.superseded);
  const earlier = lines.filter((line) => line.superseded);
  if (live.length === 0 && earlier.length === 0) return <div data-slot="schedule-table" data-state="empty">{empty ?? <p className="text-small text-ink-3">{k("schedule.empty")}</p>}</div>;

  const shown = showEarlier ? [...earlier, ...live] : live;
  const chosen = new Set(selected ?? []);
  const unpaid = live.filter((line) => line.state !== "paid" && line.state !== "waived" && line.state !== "written_off");
  const allChosen = unpaid.length > 0 && unpaid.every((line) => chosen.has(line.id));
  // Columns before "Amount": the checkbox, the number, the due date and the kind's own references.
  const lead = 2 + (selectable ? 1 : 0) + (kind === "subscription" ? 1 : 0) + (kind !== "installment" ? 1 : 0);

  const toggle = (id: string, on: boolean) => {
    const next = new Set(chosen);
    if (on) next.add(id);
    else next.delete(id);
    onSelect?.([...next]);
  };

  return (
    <div data-slot="schedule-table" data-state="ready" data-kind={kind} className="space-y-4">
      {summary ? (
        <div className="space-y-3">
          <StatStrip>
            <StatStripCell label={k("schedule.total")} value={summary.total} />
            <StatStripCell label={k("schedule.paidTotal")} value={summary.paid} />
            <StatStripCell label={k("schedule.balance")} value={summary.balance} />
            <StatStripCell strong label={k("schedule.nextDue")} value={summary.nextDue} />
          </StatStrip>
          {summary.mix ? <SummaryBar mix={summary.mix} legend={summary.legend} /> : null}
        </div>
      ) : null}

      {selectable && chosen.size > 0 ? (
        <div role="status" className="flex items-center justify-between gap-3 rounded-card border border-border bg-card px-4 py-2 text-small shadow-e3">
          <span className="tabular-nums">{selectionNote ?? k("schedule.lines", { n: chosen.size })}</span>
          {bulkAction}
        </div>
      ) : null}

      <div className="overflow-x-auto rounded-card border border-border bg-card shadow-card">
        <Table>
          <TableHeader>
            <TableRow>
              {selectable ? (
                <TableHead className="w-10">
                  <Checkbox aria-label={k("schedule.selectAll")} checked={allChosen} onCheckedChange={(on) => onSelect?.(on ? unpaid.map((line) => line.id) : [])} />
                </TableHead>
              ) : null}
              <TableHead className="w-10 text-caption text-ink-3">{k("schedule.number")}</TableHead>
              <TableHead>{k("schedule.dueDate")}</TableHead>
              {kind === "subscription" ? <TableHead>{k("schedule.period")}</TableHead> : null}
              {kind !== "installment" ? <TableHead>{kind === "payable" ? k("schedule.bill") : k("schedule.invoice")}</TableHead> : null}
              <TableHead className="text-end">{k("schedule.amount")}</TableHead>
              <TableHead className="text-end">{k("schedule.paidTotal")}</TableHead>
              <TableHead className="text-end">{k("schedule.balance")}</TableHead>
              <TableHead>{k("schedule.status")}</TableHead>
              <TableHead>{k("schedule.paidOn")}</TableHead>
              <TableHead className="w-24" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((line) => {
              const entry = SCHEDULE_LINE_STATES[line.state];
              const actions = rowActions?.(line) ?? [];
              const primary = actions.filter((action) => action.primary).slice(0, 2);
              const rest = actions.filter((action) => !primary.includes(action));
              const isUnpaid = unpaid.some((candidate) => candidate.id === line.id);
              return (
                <React.Fragment key={line.id}>
                  <TableRow data-line-state={line.state} className={cn("group/line h-11", line.superseded && "text-ink-3 line-through")}>
                    {selectable ? (
                      <TableCell>
                        {isUnpaid ? <Checkbox aria-label={k("schedule.selectLine", { n: line.number })} checked={chosen.has(line.id)} onCheckedChange={(on) => toggle(line.id, on)} /> : null}
                      </TableCell>
                    ) : null}
                    <TableCell className="text-caption tabular-nums text-ink-3">{line.number}</TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <span className="tabular-nums">{line.dueDate}</span>
                        {line.next ? <span className="rounded-full border border-status-info-line bg-status-info-soft px-2 py-0.5 text-caption font-medium text-status-info-ink">{k("schedule.next")}</span> : null}
                      </div>
                      {line.dueNote ? <p className={cn("text-caption", line.state === "late" ? "text-status-danger-ink" : "text-ink-3")}>{line.dueNote}</p> : null}
                    </TableCell>
                    {kind === "subscription" ? <TableCell className="text-small tabular-nums">{line.period}</TableCell> : null}
                    {kind !== "installment" ? <TableCell className="font-mono text-caption text-ink-3">{line.reference}</TableCell> : null}
                    <TableCell className="text-end tabular-nums">{line.amount}</TableCell>
                    <TableCell className="text-end tabular-nums">{line.paid}</TableCell>
                    <TableCell className={cn("text-end tabular-nums", line.state === "late" && "font-semibold")}>{line.balance}</TableCell>
                    <TableCell>
                      <StatusMark entry={entry} look="cell" detail={line.state === "late" && line.daysLate ? k("schedule.daysLate", { n: line.daysLate }) : undefined} />
                    </TableCell>
                    <TableCell>
                      <span className="text-small tabular-nums">{line.paidOn}</span>
                      {line.method ? <p className="text-caption text-ink-3">{line.method}</p> : null}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover/line:opacity-100">
                        {primary.map((action) => (
                          <Button key={action.id} variant="ghost" size="sm" onClick={() => action.onSelect(line)}>
                            {action.label}
                          </Button>
                        ))}
                        {rest.length > 0 ? (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="icon-sm" aria-label={k("schedule.more")}>
                                <EllipsisVertical aria-hidden />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              {rest.map((action) => (
                                <DropdownMenuItem key={action.id} onSelect={() => action.onSelect(line)}>
                                  {action.label}
                                </DropdownMenuItem>
                              ))}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                  {(line.fees ?? []).map((fee) => (
                    <TableRow key={fee.id} className="h-9">
                      <TableCell colSpan={lead} className="ps-10 text-small text-ink-2">
                        {fee.label}
                      </TableCell>
                      <TableCell className="text-end text-small tabular-nums text-ink-2">{fee.amount}</TableCell>
                      <TableCell colSpan={5} />
                    </TableRow>
                  ))}
                </React.Fragment>
              );
            })}
            {totals ? (
              <TableRow className="h-11 bg-subtle font-semibold">
                <TableCell colSpan={lead} className="text-small">
                  {k("schedule.total")}
                </TableCell>
                <TableCell className="text-end tabular-nums">{totals.amount}</TableCell>
                <TableCell className="text-end tabular-nums">{totals.paid}</TableCell>
                <TableCell className="text-end tabular-nums">{totals.balance}</TableCell>
                <TableCell colSpan={3} />
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </div>

      {earlier.length > 0 ? (
        <Button variant="ghost" size="sm" onClick={() => setShowEarlier((on) => !on)}>
          {showEarlier ? k("schedule.hideEarlier") : k("schedule.showEarlier")}
        </Button>
      ) : null}
    </div>
  );
}

/** The paid, part paid, late and remaining shares as one 8px bar with its legend in words. */
function SummaryBar({ mix, legend }: { mix: NonNullable<ScheduleSummary["mix"]>; legend?: string }) {
  const k = useKitText();
  const total = mix.paid + mix.partPaid + mix.late + mix.rest;
  const parts = [
    { id: "paid", value: mix.paid, bar: STATUS_CLASSES.success.solid, word: k("schedule.paid") },
    { id: "partPaid", value: mix.partPaid, bar: STATUS_CLASSES.warning.solid, word: k("schedule.partPaid") },
    { id: "late", value: mix.late, bar: STATUS_CLASSES.danger.solid, word: k("schedule.late") },
    { id: "rest", value: mix.rest, bar: STATUS_CLASSES.neutral.solid, word: k("schedule.upcoming") },
  ];
  return (
    <div className="space-y-2">
      <div role="img" aria-label={legend ?? parts.map((part) => `${part.word} ${part.value}`).join(", ")} className="flex h-2 overflow-hidden rounded-full bg-subtle">
        {parts.map((part) => (part.value > 0 && total > 0 ? <div key={part.id} className={part.bar} style={{ width: `${(part.value / total) * 100}%` }} /> : null))}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-ink-2">
        {parts.map((part) => (
          <li key={part.id} className="inline-flex items-center gap-1.5">
            <span aria-hidden className={cn("size-2 rounded-full", part.bar)} />
            {part.word} <span className="tabular-nums text-ink">{part.value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

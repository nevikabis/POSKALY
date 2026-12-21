"use client";

import * as React from "react";
import { Ban } from "@/components/icons/i/ban";
import { CircleCheck } from "@/components/icons/filled/circle-check";
import { CircleMinus } from "@/components/icons/i/circle-minus";
import { CircleX } from "@/components/icons/filled/circle-x";
import { Clock } from "@/components/icons/i/clock";
import { Copy } from "@/components/icons/i/copy";
import { RotateCw } from "@/components/icons/i/rotate-cw";
import { Search } from "@/components/icons/i/search";
import { cn } from "@/lib/utils";
import { Button, PlainButton } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { STATUS_CLASSES, type StatusEntry } from "@/lib/status-registry";
import { StatusMark } from "./status-mark";
import { StatusTimeline, type StatusTimelineEntry } from "./status-timeline";
import { useKitText } from "./kit-text";
import type { PatternState } from "./types";

/** The six delivery states (KIT K6). Automation runs pass their own map through `states`. */
export const DELIVERY_STATES = {
  delivered: { family: "success", icon: CircleCheck, labelKey: "cg3Kit.delivery.delivered" },
  failed: { family: "danger", icon: CircleX, labelKey: "cg3Kit.delivery.failed" },
  retrying: { family: "warning", icon: RotateCw, labelKey: "cg3Kit.delivery.retrying" },
  pending: { family: "neutral", icon: Clock, labelKey: "cg3Kit.delivery.pending" },
  stopped: { family: "danger", icon: Ban, labelKey: "cg3Kit.delivery.stopped" },
  skipped: { family: "neutral", icon: CircleMinus, labelKey: "cg3Kit.delivery.skipped" },
} as const satisfies Record<string, StatusEntry>;
export type DeliveryState = keyof typeof DELIVERY_STATES;

/** CG3 W4-J2: optional header and action words for a log whose rows are not deliveries. */
export type DeliveryColumnLabels = {
  event?: string;
  destination?: string;
  response?: string;
  duration?: string;
  tries?: string;
  /** The resend button and the payload drawer footer button ("Run again"). */
  resend?: string;
  /** The drawer footer copy button; false hides it (automation runs show no "Copy event"). */
  copyPayload?: string | false;
};

export type StateMap = Readonly<Record<string, StatusEntry>>;

export interface DeliveryRow {
  id: string;
  /** The time as the page formatted it (mono, tabular); `atTitle` is the full date on hover. */
  at: string;
  atTitle?: string;
  /** A key of `states` (the default map is `DELIVERY_STATES`). */
  state: string;
  event: string;
  destination: string;
  /** "200", an error code or "Timeout". */
  response?: string;
  responseFailed?: boolean;
  durationMs?: number;
  tries: number;
  maxTries?: number;
}

export interface DeliveryFilters {
  search: string;
  status: string;
  range: string;
}

export interface DeliveryChart {
  buckets: { label: string; ok: number; failed: number }[];
  /** "1,204 delivered · 12 failed". */
  legend: string;
}

const DEFAULT_RANGES = ["1h", "24h", "7d", "30d"];

/** K6 DeliveryLog: a dense log of attempts to send something, with status, payload and resend. */
export function DeliveryLog({
  rows,
  chart,
  filters,
  onFiltersChange,
  statusOptions,
  ranges = DEFAULT_RANGES,
  timeZone,
  live = false,
  onLiveChange,
  onRefresh,
  onOpen,
  onResend,
  states = DELIVERY_STATES,
  resendableStates = ["failed", "stopped"],
  empty,
  filteredEmpty,
  toolbarEnd,
  state = "ready",
  onRetry,
  columnLabels,
}: {
  rows: DeliveryRow[];
  chart?: DeliveryChart;
  filters: DeliveryFilters;
  onFiltersChange: (next: DeliveryFilters) => void;
  /** Quick-filter pills with counts (All · Delivered · Failed ...). Default: the delivery states, no counts. */
  statusOptions?: { id: string; label: string; count?: number }[];
  ranges?: string[];
  /** "EAT": shown in the Time header. */
  timeZone?: string;
  live?: boolean;
  onLiveChange?: (live: boolean) => void;
  /** Called every 10 seconds while Live is on and the tab is visible. */
  onRefresh?: () => void;
  onOpen: (row: DeliveryRow) => void;
  /** One id resends at once; several ids ask first. Returns a promise (the page toasts). */
  onResend?: (ids: string[]) => Promise<void> | void;
  /** Other domains (automation runs) pass their own `StatusEntry` map. */
  states?: StateMap;
  resendableStates?: string[];
  empty?: React.ReactNode;
  filteredEmpty?: React.ReactNode;
  toolbarEnd?: React.ReactNode;
  state?: PatternState;
  onRetry?: () => void;
  /** CG3 W4-J2: other domains (automation runs) name the Event, Destination, Response, Duration and Tries columns, and the resend action, in their own words. */
  columnLabels?: DeliveryColumnLabels;
}) {
  const k = useKitText();
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [focusIndex, setFocusIndex] = React.useState(0);
  const [chartOpen, setChartOpen] = React.useState(true);
  const [confirming, setConfirming] = React.useState(false);
  const [resending, setResending] = React.useState<Set<string>>(new Set());
  const searchRef = React.useRef<HTMLInputElement>(null);
  const rowRefs = React.useRef<(HTMLTableRowElement | null)[]>([]);

  React.useEffect(() => {
    if (!live || !onRefresh) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") onRefresh();
    }, 10_000);
    return () => clearInterval(timer);
  }, [live, onRefresh]);

  const options =
    statusOptions ?? [
      { id: "all", label: k("delivery.all") },
      { id: "delivered", label: k("delivery.delivered") },
      { id: "failed", label: k("delivery.failed") },
      { id: "retrying", label: k("delivery.retrying") },
      { id: "pending", label: k("delivery.pending") },
    ];

  const resend = async (ids: string[]) => {
    setResending((current) => new Set([...current, ...ids]));
    try {
      await onResend?.(ids);
    } finally {
      setResending((current) => {
        const next = new Set(current);
        ids.forEach((id) => next.delete(id));
        return next;
      });
      setSelected(new Set());
      setConfirming(false);
    }
  };

  const toolbar = (
    <div className="flex flex-wrap items-center gap-3">
      <div className="relative min-w-[220px] flex-1">
        <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
        <Input
          ref={searchRef}
          aria-label={k("delivery.search")}
          placeholder={k("delivery.search")}
          className="ps-9"
          value={filters.search}
          onChange={(event) => onFiltersChange({ ...filters, search: event.target.value })}
        />
      </div>
      <div role="group" aria-label={k("delivery.status")} className="flex flex-wrap gap-1.5">
        {options.map((option) => {
          const on = filters.status === option.id;
          return (
            <PlainButton
              key={option.id}
              type="button"
              aria-pressed={on}
              onClick={() => onFiltersChange({ ...filters, status: option.id })}
              className={cn("inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-small font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft", on ? "border-action/40 bg-action-soft text-action-ink" : "border-border-strong bg-card text-ink-2 hover:bg-subtle")}
            >
              {option.label}
              {option.count !== undefined ? <span className="tabular-nums text-ink-3">{option.count}</span> : null}
            </PlainButton>
          );
        })}
      </div>
      <Tabs value={filters.range} onValueChange={(range) => onFiltersChange({ ...filters, range })}>
        <TabsList aria-label={k("delivery.range")}>
          {ranges.map((range) => (
            <TabsTrigger key={range} value={range}>
              {range}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {onLiveChange ? (
        <label className="inline-flex items-center gap-2 text-small">
          <Switch checked={live} onCheckedChange={onLiveChange} aria-label={k("delivery.live")} />
          {live ? <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-status-success motion-reduce:animate-none" /> : null}
          {k("delivery.live")}
        </label>
      ) : null}
      {toolbarEnd}
    </div>
  );

  let body: React.ReactNode;
  if (state === "loading") {
    body = (
      <div className="space-y-2 p-4" aria-busy>
        {Array.from({ length: 8 }, (_, index) => (
          <Skeleton key={index} className="h-8 w-full" />
        ))}
      </div>
    );
  } else if (state === "error") {
    body = (
      <div role="alert" className="flex items-center justify-between gap-3 p-4 text-small text-status-danger-ink">
        <span>{k("delivery.error")}</span>
        {onRetry ? (
          <Button variant="secondary" size="sm" onClick={onRetry}>
            {k("common.retry")}
          </Button>
        ) : null}
      </div>
    );
  } else if (rows.length === 0) {
    const filtered = filters.search !== "" || filters.status !== "all";
    body = <div className="p-6">{filtered ? (filteredEmpty ?? <p className="text-small text-ink-3">{k("delivery.noMatch")}</p>) : (empty ?? <p className="text-small text-ink-3">{k("delivery.nothingYet")}</p>)}</div>;
  } else {
    body = (
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-8" />
            <TableHead>{timeZone ? k("delivery.timeZone", { zone: timeZone }) : k("delivery.time")}</TableHead>
            <TableHead>{k("delivery.status")}</TableHead>
            <TableHead>{columnLabels?.event ?? k("delivery.event")}</TableHead>
            <TableHead>{columnLabels?.destination ?? k("delivery.destination")}</TableHead>
            <TableHead>{columnLabels?.response ?? k("delivery.response")}</TableHead>
            <TableHead className="text-end">{columnLabels?.duration ?? k("delivery.duration")}</TableHead>
            <TableHead className="text-end">{columnLabels?.tries ?? k("delivery.tries")}</TableHead>
            <TableHead className="w-24" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, index) => {
            const entry = states[row.state];
            const canResend = resendableStates.includes(row.state) && onResend;
            return (
              <TableRow
                key={row.id}
                ref={(node) => {
                  rowRefs.current[index] = node;
                }}
                tabIndex={index === focusIndex ? 0 : -1}
                data-delivery-state={row.state}
                className="group/delivery h-10 cursor-pointer outline-none focus-visible:bg-subtle focus-visible:ring-[3px] focus-visible:ring-ring-soft"
                onClick={() => onOpen(row)}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  const move = (to: number) => {
                    const clamped = Math.max(0, Math.min(rows.length - 1, to));
                    setFocusIndex(clamped);
                    rowRefs.current[clamped]?.focus();
                  };
                  if (event.key === "ArrowDown" || event.key === "j") {
                    event.preventDefault();
                    move(index + 1);
                  } else if (event.key === "ArrowUp" || event.key === "k") {
                    event.preventDefault();
                    move(index - 1);
                  } else if (event.key === "Enter") {
                    onOpen(row);
                  } else if (event.key === "/") {
                    event.preventDefault();
                    searchRef.current?.focus();
                  }
                }}
              >
                <TableCell onClick={(event) => event.stopPropagation()}>
                  {canResend ? (
                    <Checkbox
                      aria-label={k("delivery.selectRow", { event: row.event })}
                      checked={selected.has(row.id)}
                      onCheckedChange={(on) =>
                        setSelected((current) => {
                          const next = new Set(current);
                          if (on) next.add(row.id);
                          else next.delete(row.id);
                          return next;
                        })
                      }
                    />
                  ) : null}
                </TableCell>
                <TableCell className="font-mono text-caption tabular-nums" title={row.atTitle}>
                  {row.at}
                </TableCell>
                <TableCell>
                  {entry ? <StatusMark entry={entry} look="cell" detail={row.state === "retrying" && row.maxTries ? k("delivery.retryOf", { n: row.tries, max: row.maxTries }) : row.state === "stopped" && row.tries ? k("delivery.stoppedAfter", { n: row.tries }) : undefined} /> : row.state}
                </TableCell>
                <TableCell className="font-mono text-caption">{row.event}</TableCell>
                <TableCell className="max-w-[240px] truncate text-small" title={row.destination}>
                  {row.destination}
                </TableCell>
                <TableCell className={cn("font-mono text-caption", row.responseFailed && "text-status-danger-ink")}>{row.response}</TableCell>
                <TableCell className="text-end text-small tabular-nums">{row.durationMs !== undefined ? k("delivery.ms", { n: row.durationMs }) : ""}</TableCell>
                <TableCell className="text-end text-small tabular-nums">{row.tries}</TableCell>
                <TableCell className="text-end" onClick={(event) => event.stopPropagation()}>
                  {canResend ? (
                    <Button variant="ghost" size="sm" disabled={resending.has(row.id)} className="opacity-0 focus-visible:opacity-100 group-hover/delivery:opacity-100" onClick={() => void resend([row.id])}>
                      <RotateCw aria-hidden /> {columnLabels?.resend ?? k("delivery.resend")}
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    );
  }

  return (
    <div data-slot="delivery-log" data-state={state} className="space-y-4">
      {state === "forbidden" ? (
        <div>{empty}</div>
      ) : (
        <>
          {toolbar}
          {chart && chart.buckets.length > 0 ? (
            <section className="rounded-card border border-border bg-card p-4 shadow-card">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-title-3">{k("delivery.chartTitle")}</h3>
                <Button variant="ghost" size="sm" aria-expanded={chartOpen} onClick={() => setChartOpen((on) => !on)}>
                  {chartOpen ? k("delivery.hideChart") : k("delivery.showChart")}
                </Button>
              </div>
              {chartOpen ? (
                <>
                  <ChartBars chart={chart} />
                  <p className="mt-2 text-caption text-ink-2">{chart.legend}</p>
                </>
              ) : null}
            </section>
          ) : null}
          {selected.size > 0 ? (
            <div role="status" className="flex items-center justify-between gap-3 rounded-card border border-border bg-card px-4 py-2 text-small shadow-e3">
              <span className="tabular-nums">{k("delivery.selected", { n: selected.size })}</span>
              {confirming ? (
                <span className="flex items-center gap-2">
                  {k("delivery.confirmResend", { n: selected.size })}
                  <Button size="sm" onClick={() => void resend([...selected])}>
                    {k("delivery.resend")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                    {k("common.cancel")}
                  </Button>
                </span>
              ) : (
                <Button size="sm" onClick={() => setConfirming(true)}>
                  {k("delivery.resend")}
                </Button>
              )}
            </div>
          ) : null}
          <div className="overflow-x-auto rounded-card border border-border bg-card shadow-card">{body}</div>
        </>
      )}
    </div>
  );
}

/** Stacked success and danger bars per bucket, 120px high. The page supplies the counts. */
function ChartBars({ chart }: { chart: DeliveryChart }) {
  const max = Math.max(1, ...chart.buckets.map((bucket) => bucket.ok + bucket.failed));
  return (
    <div role="img" aria-label={chart.legend} className="mt-3 flex h-[120px] items-end gap-1">
      {chart.buckets.map((bucket) => (
        <div key={bucket.label} title={`${bucket.label}: ${bucket.ok} / ${bucket.failed}`} className="flex h-full min-w-1 flex-1 flex-col justify-end">
          <div className={cn("w-full", STATUS_CLASSES.danger.solid)} style={{ height: `${(bucket.failed / max) * 100}%` }} />
          <div className={cn("w-full rounded-t-sm", STATUS_CLASSES.success.solid)} style={{ height: `${(bucket.ok / max) * 100}%` }} />
        </div>
      ))}
    </div>
  );
}

export interface DeliveryDetail {
  id: string;
  event: string;
  state: string;
  /** The time as formatted by the page. */
  atDisplay: string;
  destination: string;
  /** "3 of 15". */
  tryOf?: string;
  nextTry?: string;
  signatureHeader?: string;
}

/** K6 payload drawer (640, no dim): the event, its meta, Request / Response / Attempts, and Resend. */
export function DeliveryPayloadDrawer({
  open,
  onOpenChange,
  delivery,
  request,
  response,
  attempts,
  onResend,
  states = DELIVERY_STATES,
  segmentLabels,
  resendable = true,
  columnLabels,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  delivery: DeliveryDetail;
  /** Pretty-printed JSON text; secret headers already masked by the server. */
  request: string;
  response: string;
  attempts: StatusTimelineEntry[];
  onResend?: () => Promise<void> | void;
  states?: StateMap;
  /** Automation runs say "Event · Result · Steps". */
  segmentLabels?: { request: string; response: string; attempts: string };
  resendable?: boolean;
  /** CG3 W4-J2: footer button words (resend, copyPayload) and the Destination and Tries captions. */
  columnLabels?: DeliveryColumnLabels;
}) {
  const k = useKitText();
  const [segment, setSegment] = React.useState("request");
  const [busy, setBusy] = React.useState(false);
  const entry = states[delivery.state];
  const labels = segmentLabels ?? { request: k("delivery.request"), response: k("delivery.response"), attempts: k("delivery.attempts") };
  const code = segment === "request" ? request : response;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" data-slot="delivery-payload-drawer" className="w-full gap-0 sm:max-w-[640px]">
        <SheetHeader className="space-y-2 border-b border-border p-6 pe-14">
          <SheetTitle className="font-mono">{delivery.event}</SheetTitle>
          <SheetDescription asChild>
            <div className="flex items-center gap-2">
              {entry ? <StatusMark entry={entry} /> : null}
              <span className="text-small text-ink-2">{delivery.atDisplay}</span>
            </div>
          </SheetDescription>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 pt-2 text-small">
            <dt className="text-ink-3">{k("delivery.id")}</dt>
            <dd className="font-mono">{delivery.id}</dd>
            <dt className="text-ink-3">{columnLabels?.destination ?? k("delivery.destination")}</dt>
            <dd className="truncate">{delivery.destination}</dd>
            {delivery.tryOf ? (
              <>
                <dt className="text-ink-3">{columnLabels?.tries ?? k("delivery.tries")}</dt>
                <dd className="tabular-nums">{delivery.tryOf}</dd>
              </>
            ) : null}
            {delivery.nextTry ? (
              <>
                <dt className="text-ink-3">{k("delivery.nextTryLabel")}</dt>
                <dd>{delivery.nextTry}</dd>
              </>
            ) : null}
            {delivery.signatureHeader ? (
              <>
                <dt className="text-ink-3">{k("delivery.signature")}</dt>
                <dd className="font-mono">{delivery.signatureHeader}</dd>
              </>
            ) : null}
          </dl>
        </SheetHeader>
        <div className="flex-1 space-y-4 overflow-y-auto p-6">
          <Tabs value={segment} onValueChange={setSegment}>
            <TabsList>
              <TabsTrigger value="request">{labels.request}</TabsTrigger>
              <TabsTrigger value="response">{labels.response}</TabsTrigger>
              <TabsTrigger value="attempts">{labels.attempts}</TabsTrigger>
            </TabsList>
          </Tabs>
          {segment === "attempts" ? (
            <StatusTimeline variant="list" entries={attempts} />
          ) : (
            <div className="relative">
              <Button variant="ghost" size="sm" className="absolute end-2 top-2" onClick={() => void navigator.clipboard?.writeText(code)}>
                <Copy aria-hidden /> {k("secret.copy")}
              </Button>
              <pre className="max-h-[420px] overflow-auto rounded-xl bg-subtle p-4 pe-20 font-mono text-caption leading-[18px]">{code}</pre>
            </div>
          )}
        </div>
        <SheetFooter className="flex-row justify-end border-t border-border">
          {columnLabels?.copyPayload === false ? null : (
            <Button variant="secondary" onClick={() => void navigator.clipboard?.writeText(`${request}\n\n${response}`)}>
              {columnLabels?.copyPayload ?? k("delivery.copyPayload")}
            </Button>
          )}
          {resendable && onResend ? (
            <Button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onResend();
                } finally {
                  setBusy(false);
                }
              }}
            >
              {columnLabels?.resend ?? k("delivery.resend")}
            </Button>
          ) : null}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

"use client";

import * as React from "react";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { PersonAvatar } from "@/components/ui/avatar";
import { Button, PlainButton } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { NativeSelect } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { STATUS_CLASSES, type StatusEntry } from "@/lib/status-registry";
import { StatusMark } from "./status-mark";
import { kitFallback, useKitText } from "./kit-text";
import type { PatternState } from "./types";

export type SchedulerView = "day" | "week" | "staff" | "resources";
export type SchedulerColourBy = "service" | "status" | "staff";
export type SchedulerEventStyle = "default" | "requested" | "in_progress" | "completed" | "cancelled" | "no_show";
type CategoryColour = "blue" | "green" | "amber" | "red" | "violet" | "cyan" | "pink" | "lime";

export interface SchedulerColumn {
  id: string;
  title: string;
  avatarUrl?: string;
  /** "2 of 3". */
  capacity?: string;
}

/** Times are local "YYYY-MM-DDTHH:mm" strings: the pattern never touches time zones. */
export interface SchedulerEvent {
  id: string;
  columnId: string;
  start: string;
  end: string;
  title: string;
  subtitle?: string;
  /** Who the block is for, drawn as a face on a phone's agenda. */
  face?: { name: string; id?: string };
  colour: CategoryColour;
  status: StatusEntry;
  style?: SchedulerEventStyle;
  unpaid?: boolean;
  /** Over capacity on one staff or resource, worked out by the server. */
  clash?: boolean;
}

export interface SchedulerUnavailable {
  columnId: string;
  /** "HH:mm". */
  from: string;
  to: string;
  reason: string;
}

export interface SchedulerSlot {
  columnId: string;
  start: string;
  end: string;
}

const HOUR_HEIGHT = 64;
const COMPACT_HOUR_HEIGHT = 48;
const GUTTER = 56;
/** No block is drawn shorter than this: a 10 minute visit is still a line you can read and press. */
const MIN_BLOCK = 24;
/** A block this high or more has room for a second line. */
const TWO_LINES = 44;

const minutesOf = (iso: string) => {
  const [h, m] = (iso.split("T")[1] ?? "00:00").split(":");
  return Number(h) * 60 + Number(m);
};
const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const withTime = (iso: string, minutes: number) => `${iso.split("T")[0]}T${clock(minutes)}`;
const hatch = "repeating-linear-gradient(135deg, var(--border) 0, var(--border) 1px, transparent 1px, transparent 6px)";

/** The status icon of a block, with its word for a screen reader. */
function StatusGlyph({ entry, className }: { entry: StatusEntry; className?: string }) {
  const t = useTranslations();
  const Icon = entry.icon;
  const word = t.has(entry.labelKey) ? t(entry.labelKey) : (kitFallback(entry.labelKey) ?? "");
  return (
    <span className="inline-flex" title={word}>
      <Icon aria-hidden className={cn("size-3.5", className)} />
      <span className="sr-only">{word}</span>
    </span>
  );
}

/** Side-by-side lanes for overlapping blocks of one column: at most 3, the rest counted. */
function layout(events: SchedulerEvent[], shortest: number): Map<string, { lane: number; lanes: number; hidden: boolean }> {
  /** Where a block ends on screen: a short one is drawn at least `shortest` minutes long, so the one after it must not sit under it. */
  const endOf = (event: SchedulerEvent) => Math.max(minutesOf(event.end), minutesOf(event.start) + shortest);
  const result = new Map<string, { lane: number; lanes: number; hidden: boolean }>();
  const sorted = [...events].sort((a, b) => minutesOf(a.start) - minutesOf(b.start) || endOf(b) - endOf(a));
  let cluster: SchedulerEvent[] = [];
  let clusterEnd = -1;
  const flush = () => {
    const ends: number[] = [];
    const placed = cluster.map((event) => {
      let lane = ends.findIndex((end) => end <= minutesOf(event.start));
      if (lane === -1) lane = ends.length;
      ends[lane] = endOf(event);
      return { event, lane };
    });
    const lanes = Math.min(3, Math.max(1, ends.length));
    placed.forEach(({ event, lane }) => result.set(event.id, { lane: Math.min(lane, 2), lanes, hidden: lane >= 3 }));
    cluster = [];
  };
  for (const event of sorted) {
    if (cluster.length > 0 && minutesOf(event.start) >= clusterEnd) {
      flush();
      clusterEnd = -1;
    }
    cluster.push(event);
    clusterEnd = Math.max(clusterEnd, endOf(event));
  }
  if (cluster.length) flush();
  return result;
}

interface DragState {
  mode: "move" | "resize";
  id: string;
  grabOffset: number;
  columnId: string;
  startMin: number;
  endMin: number;
  valid: boolean;
}

/** K1 Scheduler: the time grid for appointments, resource bookings and field visits. Pointer events only. */
export function Scheduler({
  view,
  onViewChange,
  date,
  rangeLabel,
  now,
  columns,
  events,
  hours = { start: 8, end: 20 },
  unavailable = [],
  slotMinutes = 15,
  defaultMinutes = 30,
  colourBy = "service",
  onColourByChange,
  compact = false,
  hourHeight: hourHeightProp,
  toolbarStart,
  renderAgendaAction,
  onMove,
  onResize,
  onCreate,
  renderQuickCreate,
  onOpen,
  onRangeChange,
  leftPanel,
  empty,
  readOnly = false,
  state = "ready",
  onRetry,
}: {
  view: SchedulerView;
  onViewChange: (view: SchedulerView) => void;
  /** "YYYY-MM-DD", the day shown (or the first day of the week). */
  date: string;
  /** "Tue 2 Dec" or "1–7 Dec 2026": the page words it. */
  rangeLabel: string;
  /** The current local time "YYYY-MM-DDTHH:mm"; absent hides the now line. */
  now?: string;
  /** In day and week views a column id is its date "YYYY-MM-DD". */
  columns: SchedulerColumn[];
  events: SchedulerEvent[];
  /** The visible hours. */
  hours?: { start: number; end: number };
  unavailable?: SchedulerUnavailable[];
  slotMinutes?: number;
  defaultMinutes?: number;
  colourBy?: SchedulerColourBy;
  onColourByChange?: (value: SchedulerColourBy) => void;
  compact?: boolean;
  /** Pixels for one hour; a shop whose shortest visit is under 30 minutes gives more. */
  hourHeight?: number;
  /** Beside the Today button: the page's date picker. */
  toolbarStart?: React.ReactNode;
  /** The one step a phone's agenda row offers (a button), drawn at its end; absent or null, none. */
  renderAgendaAction?: (event: SchedulerEvent) => React.ReactNode;
  /** Drop on a new place: a promise. On refusal the page shows the reason and the block snaps back. */
  onMove?: (id: string, to: SchedulerSlot) => Promise<void> | void;
  onResize?: (id: string, end: string) => Promise<void> | void;
  onCreate?: (slot: SchedulerSlot) => void;
  /** The quick-create popover body (tabs Booking, Block time, Note); absent, `onCreate` is called at once. */
  renderQuickCreate?: (slot: SchedulerSlot, close: () => void) => React.ReactNode;
  onOpen?: (event: SchedulerEvent) => void;
  /** The ‹ › buttons and the [ ] keys: -1 or 1; "today" for the Today button. */
  onRangeChange: (direction: -1 | 1 | "today") => void;
  /** The optional 240 panel at 1280 and up: mini month, legend, "Needs attention". */
  leftPanel?: React.ReactNode;
  /** The page's quiet line or EmptyState: "No appointments on Tue 2 Dec" (and the forbidden state). */
  empty?: React.ReactNode;
  readOnly?: boolean;
  state?: PatternState;
  onRetry?: () => void;
}) {
  const k = useKitText();
  const hourHeight = hourHeightProp ?? (compact ? COMPACT_HOUR_HEIGHT : HOUR_HEIGHT);
  const shortest = Math.ceil((MIN_BLOCK / hourHeight) * 60);
  const startMin = hours.start * 60;
  const endMin = hours.end * 60;
  const totalHeight = ((endMin - startMin) / 60) * hourHeight;
  const dayKind = view === "day" || view === "week";
  const [showCancelled, setShowCancelled] = React.useState(false);
  const [drag, setDrag] = React.useState<DragState | null>(null);
  const [create, setCreate] = React.useState<{ columnId: string; a: number; b: number } | null>(null);
  const [quick, setQuick] = React.useState<SchedulerSlot | null>(null);
  const [hover, setHover] = React.useState<{ columnId: string; min: number } | null>(null);
  const [cursor, setCursor] = React.useState({ col: 0, slot: 0 });
  const [announce, setAnnounce] = React.useState("");
  const [pending, setPending] = React.useState<Record<string, SchedulerSlot>>({});
  const colRefs = React.useRef(new Map<string, HTMLDivElement>());
  const scroller = React.useRef<HTMLDivElement>(null);

  const visible = React.useMemo(
    () => events.map((event) => (pending[event.id] ? { ...event, ...pending[event.id] } : event)).filter((event) => showCancelled || event.style !== "cancelled"),
    [events, pending, showCancelled],
  );
  const clashes = visible.filter((event) => event.clash);
  const snap = (minutes: number) => Math.round(minutes / slotMinutes) * slotMinutes;

  const blocked = (columnId: string, from: number, to: number) =>
    from < startMin || to > endMin || unavailable.some((range) => range.columnId === columnId && minutesOf(`T${range.from}`) < to && minutesOf(`T${range.to}`) > from);

  /** The column and minutes under the cursor. */
  const locate = (clientX: number, clientY: number): { columnId: string; minutes: number } | null => {
    for (const [columnId, node] of colRefs.current) {
      const rect = node.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right) return { columnId, minutes: startMin + ((clientY - rect.top) / hourHeight) * 60 };
    }
    return null;
  };

  const commitMove = async (change: DragState) => {
    const event = events.find((item) => item.id === change.id);
    if (!event) return;
    const slot: SchedulerSlot = {
      columnId: change.columnId,
      start: dayKind ? `${change.columnId}T${clock(change.startMin)}` : withTime(event.start, change.startMin),
      end: dayKind ? `${change.columnId}T${clock(change.endMin)}` : withTime(event.end, change.endMin),
    };
    setPending((current) => ({ ...current, [event.id]: slot }));
    try {
      if (change.mode === "resize") await onResize?.(event.id, slot.end);
      else await onMove?.(event.id, slot);
      setAnnounce(k("scheduler.movedTo", { time: clock(change.startMin), column: columns.find((column) => column.id === change.columnId)?.title ?? "" }));
    } finally {
      setPending((current) => {
        const next = { ...current };
        delete next[event.id];
        return next;
      });
    }
  };

  React.useEffect(() => {
    if (!drag) return;
    const move = (event: PointerEvent) => {
      const at = locate(event.clientX, event.clientY);
      setDrag((current) => {
        if (!current || !at) return current;
        if (current.mode === "resize") {
          const end = Math.max(current.startMin + slotMinutes, snap(at.minutes));
          return { ...current, endMin: end, valid: !blocked(current.columnId, current.startMin, end) };
        }
        const length = current.endMin - current.startMin;
        const from = snap(at.minutes - current.grabOffset);
        return { ...current, columnId: at.columnId, startMin: from, endMin: from + length, valid: !blocked(at.columnId, from, from + length) };
      });
    };
    const up = () =>
      setDrag((current) => {
        if (current?.valid) void commitMove(current);
        return null;
      });
    const cancel = (event: KeyboardEvent) => event.key === "Escape" && setDrag(null);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", cancel);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", cancel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag?.id, drag?.mode]);

  /** A drag starts after 4px; never on touch under 768 (a tap opens the block). */
  const blockPointerDown = (event: SchedulerEvent, mode: "move" | "resize") => (down: React.PointerEvent) => {
    if (readOnly || down.button !== 0) return;
    if (down.pointerType === "touch" && window.innerWidth < 768) return;
    down.stopPropagation();
    const at = locate(down.clientX, down.clientY);
    const origin = { x: down.clientX, y: down.clientY, grab: at ? at.minutes - minutesOf(event.start) : 0 };
    const probe = (move: PointerEvent) => {
      if (Math.hypot(move.clientX - origin.x, move.clientY - origin.y) > 4) {
        setDrag({ mode, id: event.id, grabOffset: origin.grab, columnId: event.columnId, startMin: minutesOf(event.start), endMin: minutesOf(event.end), valid: true });
        stop();
      }
    };
    const stop = () => {
      window.removeEventListener("pointermove", probe);
      window.removeEventListener("pointerup", stop);
    };
    window.addEventListener("pointermove", probe);
    window.addEventListener("pointerup", stop);
  };

  /** Drag to create: press on empty time and drag. */
  const emptyPointerDown = (columnId: string) => (down: React.PointerEvent<HTMLDivElement>) => {
    if (readOnly || down.button !== 0 || !onCreate || down.target !== down.currentTarget) return;
    const rect = down.currentTarget.getBoundingClientRect();
    const at = (clientY: number) => snap(startMin + ((clientY - rect.top) / hourHeight) * 60);
    const a = at(down.clientY);
    if (blocked(columnId, a, a + slotMinutes)) return;
    setQuick(null);
    setCreate({ columnId, a, b: a + slotMinutes });
    const move = (event: PointerEvent) => setCreate((current) => (current ? { ...current, b: Math.max(current.a + slotMinutes, at(event.clientY)) } : current));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setCreate((current) => {
        if (current) {
          const length = current.b - current.a <= slotMinutes ? defaultMinutes : current.b - current.a;
          const day = dayKind ? columnId : date;
          const slot: SchedulerSlot = { columnId, start: `${day}T${clock(current.a)}`, end: `${day}T${clock(current.a + length)}` };
          if (renderQuickCreate) setQuick(slot);
          else onCreate(slot);
        }
        return null;
      });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const gridKeys = (event: React.KeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    const slots = Math.floor((endMin - startMin) / slotMinutes);
    const step = (col: number, slot: number) => setCursor({ col: Math.max(0, Math.min(columns.length - 1, col)), slot: Math.max(0, Math.min(slots - 1, slot)) });
    const key = event.key;
    if (key === "ArrowRight") step(cursor.col + 1, cursor.slot);
    else if (key === "ArrowLeft") step(cursor.col - 1, cursor.slot);
    else if (key === "ArrowDown") step(cursor.col, cursor.slot + 1);
    else if (key === "ArrowUp") step(cursor.col, cursor.slot - 1);
    else if (key === "Enter") {
      const column = columns[cursor.col];
      if (!column || readOnly || !onCreate) return;
      const from = startMin + cursor.slot * slotMinutes;
      const day = dayKind ? column.id : date;
      const slot: SchedulerSlot = { columnId: column.id, start: `${day}T${clock(from)}`, end: `${day}T${clock(from + defaultMinutes)}` };
      if (renderQuickCreate) setQuick(slot);
      else onCreate(slot);
    } else if (key === "t" || key === "T") onRangeChange("today");
    else if (key === "[") onRangeChange(-1);
    else if (key === "]") onRangeChange(1);
    else if (key === "d" || key === "D") onViewChange("day");
    else if (key === "w" || key === "W") onViewChange("week");
    else if (key === "s" || key === "S") onViewChange("staff");
    else if (key === "r" || key === "R") onViewChange("resources");
    else return;
    event.preventDefault();
  };

  /** Enter opens; Alt+arrows move one slot or to the next column; Alt+Shift+up/down resizes. */
  const blockKeys = (item: SchedulerEvent) => (event: React.KeyboardEvent) => {
    if (event.key === "Enter") return onOpen?.(item);
    if (!event.altKey || readOnly) return;
    const from = minutesOf(item.start);
    const to = minutesOf(item.end);
    const change = (patch: Partial<DragState>) => void commitMove({ mode: "move", id: item.id, grabOffset: 0, columnId: item.columnId, startMin: from, endMin: to, valid: true, ...patch });
    if (event.shiftKey && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      change({ mode: "resize", endMin: Math.max(from + slotMinutes, to + (event.key === "ArrowDown" ? slotMinutes : -slotMinutes)) });
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? slotMinutes : -slotMinutes;
      if (!blocked(item.columnId, from + delta, to + delta)) change({ startMin: from + delta, endMin: to + delta });
    } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const target = columns[columns.findIndex((column) => column.id === item.columnId) + (event.key === "ArrowRight" ? 1 : -1)];
      if (target && !blocked(target.id, from, to)) change({ columnId: target.id });
    }
  };

  const hourLabels = Array.from({ length: hours.end - hours.start }, (_, index) => hours.start + index);
  const nowDay = now?.split("T")[0];
  const nowMin = now ? minutesOf(now) : null;
  const columnMinWidth = view === "staff" || view === "resources" ? 160 : 120;
  const gridWidth = GUTTER + columns.length * columnMinWidth;
  const nowInRange = nowMin !== null && nowMin >= startMin && nowMin <= endMin;
  const todayShown = nowDay !== undefined && (dayKind ? columns.some((column) => column.id === nowDay) : date === nowDay);

  // A day opens at the hour that matters: an hour before now on today, the first hour of the grid on another day.
  const opened = React.useRef("");
  React.useEffect(() => {
    const node = scroller.current;
    const key = `${date}|${view}`;
    if (!node || state !== "ready" || opened.current === key) return;
    opened.current = key;
    node.scrollTop = todayShown && nowInRange ? Math.max(0, ((nowMin! - 60 - startMin) / 60) * hourHeight) : 0;
  }, [date, view, state, todayShown, nowInRange, nowMin, startMin, hourHeight]);

  if (state === "forbidden") return <div data-slot="scheduler" data-state="forbidden">{empty}</div>;

  const agenda = [...visible].sort((a, b) => (a.start < b.start ? -1 : 1));
  const noEvents = k("scheduler.none", { day: rangeLabel });

  return (
    <div data-slot="scheduler" data-state={state} data-view={view} data-readonly={readOnly || undefined} className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <IconButton label={k("scheduler.previous")} onClick={() => onRangeChange(-1)}>
          <ChevronLeft aria-hidden />
        </IconButton>
        <IconButton label={k("scheduler.next")} onClick={() => onRangeChange(1)}>
          <ChevronRight aria-hidden />
        </IconButton>
        <Button variant="secondary" size="sm" onClick={() => onRangeChange("today")}>
          {k("scheduler.today")}
        </Button>
        {toolbarStart}
        <h2 className="ms-1 text-title-2">{rangeLabel}</h2>
        {clashes.length > 0 ? (
          <PlainButton
            type="button"
            onClick={() => document.querySelector<HTMLElement>(`[data-event="${clashes[0]!.id}"]`)?.scrollIntoView({ block: "center" })}
            className="inline-flex items-center gap-1.5 rounded-full border border-status-danger-line bg-status-danger-soft px-2.5 py-1 text-caption font-medium text-status-danger-ink"
          >
            <TriangleAlert aria-hidden className="size-3.5" /> {k("scheduler.clashes", { n: clashes.length })}
          </PlainButton>
        ) : null}
        <div className="ms-auto flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-2 text-small text-ink-2">
            <Switch checked={showCancelled} onCheckedChange={setShowCancelled} aria-label={k("scheduler.showCancelled")} />
            {k("scheduler.showCancelled")}
          </label>
          <Tabs value={view} onValueChange={(next) => onViewChange(next as SchedulerView)}>
            <TabsList aria-label={k("scheduler.view")}>
              <TabsTrigger value="day">{k("scheduler.day")}</TabsTrigger>
              <TabsTrigger value="week">{k("scheduler.week")}</TabsTrigger>
              <TabsTrigger value="staff">{k("scheduler.staff")}</TabsTrigger>
              <TabsTrigger value="resources">{k("scheduler.resources")}</TabsTrigger>
            </TabsList>
          </Tabs>
          {onColourByChange ? (
            <NativeSelect aria-label={k("scheduler.colourBy")} value={colourBy} onChange={(event) => onColourByChange(event.target.value as SchedulerColourBy)}>
              <option value="service">{k("scheduler.colourService")}</option>
              <option value="status">{k("scheduler.colourStatus")}</option>
              <option value="staff">{k("scheduler.colourStaff")}</option>
            </NativeSelect>
          ) : null}
        </div>
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {announce}
      </p>
      {state === "error" ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-card border border-status-danger-line bg-status-danger-soft p-3 text-small text-status-danger-ink">
          <span>{k("scheduler.error")}</span>
          {onRetry ? (
            <Button variant="secondary" size="sm" onClick={onRetry}>
              {k("common.retry")}
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 gap-4">
        {leftPanel ? <aside className="hidden w-[240px] shrink-0 xl:block">{leftPanel}</aside> : null}

        {/* Phone (under 768): the agenda list grouped by time. */}
        <ul className="min-w-0 flex-1 self-start divide-y divide-border rounded-card border border-border bg-card md:hidden" aria-label={rangeLabel}>
          {state === "loading" ? (
            [0, 1, 2].map((row) => (
              <li key={row} className="p-3">
                <Skeleton className="h-10 w-full" />
              </li>
            ))
          ) : agenda.length === 0 ? (
            <li className="p-4 text-center text-small text-ink-3">{empty ?? noEvents}</li>
          ) : (
            agenda.map((event) => (
              <li key={event.id} className="flex items-center gap-2 pe-3">
                <PlainButton type="button" onClick={() => onOpen?.(event)} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 py-2 ps-3 text-start">
                  <span className="w-11 shrink-0 text-caption tabular-nums text-ink-2">{clock(minutesOf(event.start))}</span>
                  {event.face ? <PersonAvatar name={event.face.name} id={event.face.id} className="size-9" /> : null}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-small font-semibold">{event.title}</span>
                    <span className="block truncate text-caption text-ink-2">{event.subtitle}</span>
                  </span>
                  <StatusMark entry={event.status} look="cell" />
                </PlainButton>
                {renderAgendaAction?.(event)}
              </li>
            ))
          )}
        </ul>

        <div ref={scroller} className="hidden min-h-0 min-w-0 flex-1 overflow-auto rounded-card border border-border bg-card shadow-card md:block">
          <div className="sticky top-0 z-20 flex border-b border-border bg-card" style={{ minWidth: gridWidth }}>
            <div className="sticky start-0 z-30 shrink-0 bg-card" style={{ width: GUTTER }} />
            {columns.map((column) => (
              <div key={column.id} className="flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 border-s border-border px-2" style={{ minWidth: columnMinWidth }}>
                {dayKind ? (
                  <span className={cn("rounded-full px-2 text-small font-medium", column.id === nowDay && "bg-action text-action-foreground")}>{column.title}</span>
                ) : (
                  <span className="flex w-full min-w-0 items-center justify-center gap-2" title={column.title}>
                    <PersonAvatar name={column.title} id={column.id} image={column.avatarUrl} className="size-6 shrink-0 text-micro" />
                    <span className="min-w-0 truncate text-small font-medium">{column.title}</span>
                  </span>
                )}
                {column.capacity ? <span className="text-caption text-ink-3">{column.capacity}</span> : null}
              </div>
            ))}
          </div>

          {state === "loading" ? (
            <div className="flex" style={{ height: totalHeight, minWidth: gridWidth }} aria-busy>
              <div style={{ width: GUTTER }} />
              {columns.map((column) => (
                <div key={column.id} className="flex-1 space-y-8 border-s border-border p-2" style={{ minWidth: columnMinWidth }}>
                  {[0, 1, 2].map((row) => (
                    <Skeleton key={row} className="h-14 w-full rounded-lg" />
                  ))}
                </div>
              ))}
            </div>
          ) : (
            <div
              role="grid"
              aria-label={rangeLabel}
              tabIndex={0}
              onKeyDown={gridKeys}
              className="relative flex outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft"
              style={{ height: totalHeight, minWidth: gridWidth }}
            >
              <div className="sticky start-0 z-10 shrink-0 bg-card" style={{ width: GUTTER }}>
                {hourLabels.map((hour) => (
                  <div key={hour} className="relative text-end" style={{ height: hourHeight }}>
                    <span className="absolute -top-2 end-2 bg-card text-caption tabular-nums text-ink-3">{hour === hours.start ? "" : clock(hour * 60)}</span>
                  </div>
                ))}
                {nowInRange && nowDay && (dayKind ? columns.some((column) => column.id === nowDay) : date === nowDay) ? (
                  <span className="absolute end-1 z-20 -translate-y-1/2 rounded bg-status-danger px-1 text-micro font-medium text-white" style={{ top: ((nowMin! - startMin) / 60) * hourHeight }}>
                    {clock(nowMin!)}
                  </span>
                ) : null}
              </div>

              {columns.map((column, columnIndex) => {
                const columnEvents = visible.filter((event) => event.columnId === column.id);
                const lanes = layout(columnEvents, shortest);
                const hidden = columnEvents.filter((event) => lanes.get(event.id)?.hidden);
                const isNow = nowInRange && (dayKind ? column.id === nowDay : date === nowDay);
                return (
                  <div
                    key={column.id}
                    ref={(node) => {
                      if (node) colRefs.current.set(column.id, node);
                      else colRefs.current.delete(column.id);
                    }}
                    role="gridcell"
                    aria-label={column.title}
                    data-col={column.id}
                    onPointerDown={emptyPointerDown(column.id)}
                    onPointerMove={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      setHover({ columnId: column.id, min: snap(startMin + ((event.clientY - rect.top) / hourHeight) * 60) });
                    }}
                    onPointerLeave={() => setHover(null)}
                    className="relative flex-1 border-s border-border"
                    style={{ minWidth: columnMinWidth, backgroundImage: `repeating-linear-gradient(to bottom, var(--border) 0, var(--border) 1px, transparent 1px, transparent ${hourHeight}px)` }}
                  >
                    {unavailable
                      .filter((range) => range.columnId === column.id)
                      .map((range) => {
                        const from = Math.max(startMin, minutesOf(`T${range.from}`));
                        const to = Math.min(endMin, minutesOf(`T${range.to}`));
                        if (to <= from) return null;
                        return (
                          <Tooltip key={`${range.from}-${range.to}`}>
                            <TooltipTrigger asChild>
                              <div data-unavailable className="absolute inset-x-0" style={{ top: ((from - startMin) / 60) * hourHeight, height: ((to - from) / 60) * hourHeight, backgroundImage: hatch }} />
                            </TooltipTrigger>
                            <TooltipContent>{range.reason}</TooltipContent>
                          </Tooltip>
                        );
                      })}

                    {hover && hover.columnId === column.id && !readOnly && onCreate && !drag && !create && !blocked(column.id, hover.min, hover.min + slotMinutes) ? (
                      <span className="pointer-events-none absolute start-1 text-caption text-ink-3" style={{ top: ((hover.min - startMin) / 60) * hourHeight }}>
                        {k("scheduler.plusTime", { time: clock(hover.min) })}
                      </span>
                    ) : null}

                    {cursor.col === columnIndex ? (
                      <span aria-hidden className="pointer-events-none absolute inset-x-0 border-y border-dashed border-action/60" style={{ top: (cursor.slot * slotMinutes * hourHeight) / 60, height: (slotMinutes * hourHeight) / 60 }} />
                    ) : null}

                    {columnEvents.map((event) => {
                      const place = lanes.get(event.id) ?? { lane: 0, lanes: 1, hidden: false };
                      if (place.hidden) return null;
                      const from = Math.max(startMin, minutesOf(event.start));
                      const length = Math.min(endMin, minutesOf(event.end)) - from;
                      const height = Math.max(MIN_BLOCK, (length / 60) * hourHeight - 1);
                      const style = event.style ?? "default";
                      const byStatus = colourBy === "status";
                      const family = STATUS_CLASSES[event.status.family];
                      return (
                        <div
                          key={event.id}
                          data-event={event.id}
                          data-style={style}
                          data-clash={event.clash || undefined}
                          role="button"
                          tabIndex={0}
                          aria-label={`${clock(minutesOf(event.start))} ${event.title}`}
                          onClick={() => !drag && onOpen?.(event)}
                          onKeyDown={blockKeys(event)}
                          onPointerDown={blockPointerDown(event, "move")}
                          className={cn(
                            "absolute overflow-hidden rounded-lg border-s-[3px] p-1.5 text-start outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft",
                            byStatus ? cn(family.soft, family.line) : "text-foreground",
                            style === "requested" && "border border-dashed border-border-strong",
                            style === "in_progress" && "border-[1.5px] border-solid border-action",
                            style === "completed" && "opacity-70",
                            style === "cancelled" && "line-through",
                            event.clash && "outline-2 outline-dashed outline-status-danger",
                            drag?.id === event.id && "opacity-40",
                          )}
                          style={{
                            top: ((from - startMin) / 60) * hourHeight,
                            height,
                            insetInlineStart: `${(place.lane / place.lanes) * 100}%`,
                            width: `${100 / place.lanes}%`,
                            ...(byStatus ? {} : { backgroundColor: `var(--cat-${event.colour}-soft)`, borderInlineStartColor: `var(--cat-${event.colour})` }),
                            ...(style === "cancelled" ? { backgroundImage: hatch } : {}),
                          }}
                        >
                          <>
                              {/* One line "10:30 Genet, Vaccine" while there is no room for two. */}
                              <p className="flex items-center gap-1 truncate pe-5 text-caption">
                                <span className="font-medium tabular-nums text-ink-2">{clock(minutesOf(event.start))}</span>
                                <span className="truncate text-small font-semibold">{event.title}{height < TWO_LINES && event.subtitle ? <span className="font-normal text-ink-2">, {event.subtitle}</span> : null}</span>
                              </p>
                              {height >= TWO_LINES && event.subtitle ? <p className="truncate pe-5 text-caption text-ink-2">{event.subtitle}</p> : null}
                              <span className="absolute end-1 top-1 flex items-center gap-1">
                                {event.unpaid ? <span role="img" aria-label={k("scheduler.unpaid")} className="size-1.5 rounded-full bg-status-warning" /> : null}
                                {event.clash ? <TriangleAlert aria-label={k("scheduler.clash")} className="size-3.5 text-status-danger-ink" /> : null}
                                <StatusGlyph entry={event.status} className={style === "no_show" ? "text-status-danger-ink" : undefined} />
                              </span>
                          </>
                          {!readOnly ? <span aria-hidden className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize" onPointerDown={blockPointerDown(event, "resize")} /> : null}
                        </div>
                      );
                    })}

                    {hidden.length > 0 ? (
                      <Popover>
                        <PopoverTrigger asChild>
                          <PlainButton type="button" className="absolute end-1 top-1 z-10 rounded-full border border-border bg-card px-2 py-0.5 text-caption shadow-e1">
                            {k("scheduler.more", { n: hidden.length })}
                          </PlainButton>
                        </PopoverTrigger>
                        <PopoverContent align="end" className="w-64 p-1">
                          {hidden.map((event) => (
                            <PlainButton key={event.id} type="button" onClick={() => onOpen?.(event)} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-small hover:bg-subtle">
                              <span className="tabular-nums text-ink-2">{clock(minutesOf(event.start))}</span>
                              <span className="truncate">{event.title}</span>
                            </PlainButton>
                          ))}
                        </PopoverContent>
                      </Popover>
                    ) : null}

                    {drag && drag.columnId === column.id ? (
                      <div
                        aria-hidden
                        data-drag-ghost
                        className={cn("pointer-events-none absolute inset-x-1 rounded-lg border-2 border-dashed", drag.valid ? "border-action bg-action-soft" : "border-status-danger bg-status-danger-soft")}
                        style={{ top: ((drag.startMin - startMin) / 60) * hourHeight, height: ((drag.endMin - drag.startMin) / 60) * hourHeight }}
                      >
                        <span className="absolute -top-6 start-0 whitespace-nowrap rounded bg-ink-fill px-1.5 py-0.5 text-caption text-ink-fill-foreground">
                          {drag.valid ? `${clock(drag.startMin)}–${clock(drag.endMin)} · ${column.title}` : k("scheduler.notAvailable")}
                        </span>
                      </div>
                    ) : null}
                    {create && create.columnId === column.id ? (
                      <div aria-hidden className="pointer-events-none absolute inset-x-1 rounded-lg border-2 border-dashed border-action bg-action-soft" style={{ top: ((create.a - startMin) / 60) * hourHeight, height: ((create.b - create.a) / 60) * hourHeight }}>
                        <span className="p-1 text-caption tabular-nums text-action-ink">
                          {clock(create.a)}–{clock(create.b)}
                        </span>
                      </div>
                    ) : null}
                    {quick && quick.columnId === column.id && renderQuickCreate ? (
                      <div role="dialog" aria-label={k("scheduler.quickCreate")} className="absolute start-2 z-30 w-72 rounded-xl border border-border bg-popover p-3 shadow-e2" style={{ top: ((minutesOf(quick.start) - startMin) / 60) * hourHeight }}>
                        {renderQuickCreate(quick, () => setQuick(null))}
                      </div>
                    ) : null}
                    {isNow ? (
                      <div aria-hidden className="pointer-events-none absolute inset-x-0 z-10 h-[1.5px] bg-status-danger" style={{ top: ((nowMin! - startMin) / 60) * hourHeight }}>
                        <span className="absolute -start-1 -top-[2.25px] size-1.5 rounded-full bg-status-danger" />
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
          {state === "ready" && visible.length === 0 ? <p className="py-3 text-center text-small text-ink-3">{empty ?? noEvents}</p> : null}
        </div>
      </div>
    </div>
  );
}

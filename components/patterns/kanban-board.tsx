"use client";

import * as React from "react";
import { EllipsisVertical } from "@/components/icons/i/ellipsis-vertical";
import { cn } from "@/lib/utils";
import { Avatar, AvatarFallback, AvatarImage, PersonAvatar } from "@/components/ui/avatar";
import { Button, PlainButton } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { STATUS_CLASSES, type StatusFamily } from "@/lib/status-registry";
import { useKitText } from "./kit-text";
import type { PatternState } from "./types";

export interface KanbanColumn {
  id: string;
  title: string;
  family: StatusFamily;
  count: number;
  /** "Br 84,000.00", as the page formatted it. */
  total?: string;
  /** Work-in-progress limit: shows "5 / 6", in warning ink when over. */
  limit?: number;
  /** Columns a card may come from; absent means any. */
  allowedFrom?: string[];
}

export interface KanbanCardData {
  id: string;
  columnId: string;
  /** "JC-0142". */
  reference: string;
  title: string;
  /** The line under the title (a problem, a short note); compact cards only. */
  subtitle?: string;
  meta?: string;
  assignee?: { name: string; avatarUrl?: string };
  /** Display string. */
  amount?: string;
  due?: { label: string; family: StatusFamily };
  tags?: string[];
  /** "Parts 2 of 3". */
  progress?: string;
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2);

/** One card (K15): reference and due chip, title, assignee and amount, tags and progress. */
export function KanbanCard({
  card,
  columns,
  readOnly,
  lifted,
  onOpen,
  onMoveTo,
  onPointerDown,
  onKeyDown,
  registerRef,
  tabIndex = -1,
  compact = false,
}: {
  card: KanbanCardData;
  columns: KanbanColumn[];
  readOnly?: boolean;
  lifted?: boolean;
  onOpen?: (card: KanbanCardData) => void;
  onMoveTo?: (card: KanbanCardData, columnId: string) => void;
  onPointerDown?: (event: React.PointerEvent<HTMLDivElement>) => void;
  onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  registerRef?: (node: HTMLDivElement | null) => void;
  tabIndex?: number;
  compact?: boolean;
}) {
  const k = useKitText();
  const moveMenu = !readOnly ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="quiet" size="icon-sm" aria-label={k("kanban.more", { ref: card.reference })} onPointerDown={(event) => event.stopPropagation()}>
          <EllipsisVertical aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{k("kanban.moveTo")}</DropdownMenuLabel>
        {columns
          .filter((column) => column.id !== card.columnId && (!column.allowedFrom || column.allowedFrom.includes(card.columnId)))
          .map((column) => (
            <DropdownMenuItem key={column.id} onSelect={() => onMoveTo?.(card, column.id)}>
              {column.title}
            </DropdownMenuItem>
          ))}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : null;
  if (compact) {
    // The plain card: the item, what is wrong, who it is for, when it is due and what it costs. Only a late due is red.
    return (
      <div
        ref={registerRef}
        role="listitem"
        data-slot="kanban-card"
        data-card={card.id}
        tabIndex={tabIndex}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
        className={cn(
          "relative flex touch-pan-y flex-col gap-1 rounded-xl border border-border bg-card p-3 shadow-card outline-none transition-shadow hover:border-border-strong hover:shadow-e2 focus-visible:ring-[3px] focus-visible:ring-ring-soft",
          lifted && "opacity-90 shadow-e3",
        )}
      >
        <div className="flex items-start gap-1">
          <PlainButton type="button" onClick={() => onOpen?.(card)} className="line-clamp-2 min-w-0 flex-1 text-start text-body font-semibold text-ink outline-none focus-visible:underline">
            {card.title}
          </PlainButton>
          {moveMenu ? <span className="-me-1 -mt-1 shrink-0">{moveMenu}</span> : null}
        </div>
        {card.subtitle ? <p className="line-clamp-2 text-small text-ink-2">{card.subtitle}</p> : null}
        <div className="mt-1 flex items-center gap-2 text-small text-ink-2">
          {card.meta ? <PersonAvatar name={card.meta} className="size-5 text-micro" /> : null}
          <span className="min-w-0 flex-1 truncate text-ink">{card.meta}</span>
          <span className="shrink-0 text-caption tabular-nums text-ink-3">{card.reference}</span>
        </div>
        {card.due || card.amount ? (
          <div className="flex items-baseline justify-between gap-2 text-small">
            {card.due ? <span className={cn("min-w-0 truncate", card.due.family === "neutral" ? "text-ink-2" : STATUS_CLASSES[card.due.family].ink)}>{card.due.label}</span> : <span />}
            {card.amount ? <span className="shrink-0 font-medium tabular-nums text-ink">{card.amount}</span> : null}
          </div>
        ) : null}
        {card.tags?.length || card.progress ? (
          <div className="flex flex-wrap items-center gap-1.5 text-caption text-ink-3">
            {(card.tags ?? []).slice(0, 2).map((tag) => (
              <span key={tag} className="rounded-full bg-muted px-2 py-0.5 text-ink-2">
                {tag}
              </span>
            ))}
            {(card.tags?.length ?? 0) > 2 ? <span>+{(card.tags?.length ?? 0) - 2}</span> : null}
            {card.progress ? <span className="ms-auto">{card.progress}</span> : null}
          </div>
        ) : null}
      </div>
    );
  }
  return (
    <div
      ref={registerRef}
      role="listitem"
      data-slot="kanban-card"
      data-card={card.id}
      tabIndex={tabIndex}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      className={cn(
        "relative flex touch-pan-y flex-col gap-1.5 rounded-xl border border-border bg-card p-3 shadow-card outline-none transition-shadow hover:border-border-strong hover:shadow-e2 focus-visible:ring-[3px] focus-visible:ring-ring-soft",
        lifted && "opacity-90 shadow-e3",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-caption text-ink-3">{card.reference}</span>
        <span className="flex items-center gap-1">
          {card.due ? (
            <span className={cn("rounded-full border px-2 py-0.5 text-caption font-medium", STATUS_CLASSES[card.due.family].soft, STATUS_CLASSES[card.due.family].ink, STATUS_CLASSES[card.due.family].line)}>{card.due.label}</span>
          ) : null}
          {moveMenu}
        </span>
      </div>
      <PlainButton type="button" onClick={() => onOpen?.(card)} className="line-clamp-2 text-start text-body font-medium outline-none focus-visible:underline">
        {card.title}
      </PlainButton>
      {card.meta || card.assignee || card.amount ? (
        <div className="flex items-center justify-between gap-2 text-caption text-ink-2">
          <span className="flex min-w-0 items-center gap-1.5">
            {card.assignee ? (
              <Avatar className="size-5">
                {card.assignee.avatarUrl ? <AvatarImage src={card.assignee.avatarUrl} alt="" /> : null}
                <AvatarFallback seed={card.assignee.name} className="text-micro">
                  {initials(card.assignee.name)}
                </AvatarFallback>
              </Avatar>
            ) : null}
            <span className="truncate">{card.meta}</span>
          </span>
          {card.amount ? <span className="tabular-nums">{card.amount}</span> : null}
        </div>
      ) : null}
      {card.tags?.length || card.progress ? (
        <div className="flex flex-wrap items-center gap-1.5 text-caption text-ink-3">
          {(card.tags ?? []).slice(0, 2).map((tag) => (
            <span key={tag} className="rounded-full bg-muted px-2 py-0.5 text-ink-2">
              {tag}
            </span>
          ))}
          {(card.tags?.length ?? 0) > 2 ? <span>+{(card.tags?.length ?? 0) - 2}</span> : null}
          {card.progress ? <span className="ms-auto">{card.progress}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

interface DragState {
  cardId: string;
  from: string;
  over: string | null;
  x: number;
  y: number;
}

/** K15 KanbanBoard: records in stage columns that people move along. A view of an A1 list page. */
export function KanbanBoard({
  columns,
  cards,
  onMove,
  onOpen,
  onMore,
  pageSize = 20,
  readOnly = false,
  noun = "cards",
  state = "ready",
  empty,
  onRetry,
  compact = false,
}: {
  columns: KanbanColumn[];
  cards: KanbanCardData[];
  /** Drop calls this; a promise. On refusal the board snaps back and the page toasts the reason. */
  onMove: (cardId: string, toColumn: string, index: number) => Promise<void> | void;
  onOpen?: (card: KanbanCardData) => void;
  /** "Show 20 more" at a lane's foot. */
  onMore?: (columnId: string) => void;
  pageSize?: number;
  readOnly?: boolean;
  /** "jobs": the empty lane says "No jobs". */
  noun?: string;
  state?: PatternState;
  empty?: React.ReactNode;
  onRetry?: () => void;
  /**
   * The plain board of a workshop: lanes 264 wide, a lane with no card folds to a narrow strip (its name turned, its count)
   * that opens on a click, and cards say the item, the problem, the customer and the due line (`KanbanCardData.subtitle`).
   */
  compact?: boolean;
}) {
  const k = useKitText();
  const [opened, setOpened] = React.useState<Set<string>>(new Set());
  const [drag, setDrag] = React.useState<DragState | null>(null);
  const [collapsed, setCollapsed] = React.useState<Set<string>>(new Set());
  const [phoneLane, setPhoneLane] = React.useState(columns[0]?.id ?? "");
  const [pending, setPending] = React.useState<Record<string, string>>({});
  const [announce, setAnnounce] = React.useState("");
  const [picked, setPicked] = React.useState<{ id: string; column: number; index: number } | null>(null);
  const origin = React.useRef<{ x: number; y: number; cardId: string; from: string } | null>(null);
  const cardRefs = React.useRef(new Map<string, HTMLDivElement>());

  const columnOf = (card: KanbanCardData) => pending[card.id] ?? card.columnId;
  const cardsIn = (columnId: string) => cards.filter((card) => columnOf(card) === columnId);
  const allowed = (from: string, to: string) => {
    if (from === to) return true;
    const target = columns.find((column) => column.id === to);
    return !target?.allowedFrom || target.allowedFrom.includes(from);
  };

  const commit = async (cardId: string, to: string, index: number) => {
    const card = cards.find((item) => item.id === cardId);
    if (!card || (columnOf(card) === to && index < 0)) return;
    setPending((current) => ({ ...current, [cardId]: to }));
    try {
      await onMove(cardId, to, index);
    } finally {
      setPending((current) => {
        const next = { ...current };
        delete next[cardId];
        return next;
      });
    }
  };

  React.useEffect(() => {
    if (!drag) return;
    const move = (event: PointerEvent) => {
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-lane]");
      setDrag((current) => (current ? { ...current, x: event.clientX, y: event.clientY, over: target?.dataset.lane ?? null } : current));
    };
    const up = () => {
      setDrag((current) => {
        if (current?.over && current.over !== current.from && allowed(current.from, current.over)) void commit(current.cardId, current.over, cardsIn(current.over).length);
        return null;
      });
    };
    const key = (event: KeyboardEvent) => event.key === "Escape" && setDrag(null);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", key);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag?.cardId]);

  // Start a drag after 4px of movement, never on touch under 768 (phones move with "Move to…").
  const pointerDown = (card: KanbanCardData) => (event: React.PointerEvent<HTMLDivElement>) => {
    if (readOnly || event.button !== 0 || (event.target as HTMLElement).closest("button,a,input")) return;
    origin.current = { x: event.clientX, y: event.clientY, cardId: card.id, from: columnOf(card) };
    const probe = (move: PointerEvent) => {
      const start = origin.current;
      if (!start) return;
      if (Math.hypot(move.clientX - start.x, move.clientY - start.y) > 4) {
        setDrag({ cardId: start.cardId, from: start.from, over: start.from, x: move.clientX, y: move.clientY });
        cleanup();
      }
    };
    const cleanup = () => {
      origin.current = null;
      window.removeEventListener("pointermove", probe);
      window.removeEventListener("pointerup", cleanup);
    };
    window.addEventListener("pointermove", probe);
    window.addEventListener("pointerup", cleanup);
  };

  // Keyboard: Space picks up, arrows choose the place, Space drops, Esc cancels; plain arrows rove between cards.
  const keyDown = (card: KanbanCardData, columnIndex: number, index: number) => (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (picked) {
      if (event.key === "Escape") {
        setPicked(null);
        setAnnounce("");
      } else if (event.key === " " || event.key === "Enter") {
        event.preventDefault();
        const to = columns[picked.column];
        if (to && allowed(columnOf(card), to.id)) void commit(card.id, to.id, picked.index);
        setPicked(null);
      } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        const column = Math.max(0, Math.min(columns.length - 1, picked.column + (event.key === "ArrowRight" ? 1 : -1)));
        const next = { ...picked, column, index: 0 };
        setPicked(next);
        setAnnounce(k("kanban.position", { column: columns[column]?.title ?? "", n: 1, total: cardsIn(columns[column]?.id ?? "").length + 1 }));
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const total = cardsIn(columns[picked.column]?.id ?? "").length;
        const position = Math.max(0, Math.min(total, picked.index + (event.key === "ArrowDown" ? 1 : -1)));
        setPicked({ ...picked, index: position });
        setAnnounce(k("kanban.position", { column: columns[picked.column]?.title ?? "", n: position + 1, total: total + 1 }));
      }
      return;
    }
    if (event.key === " " && !readOnly) {
      event.preventDefault();
      setPicked({ id: card.id, column: columnIndex, index });
      setAnnounce(`${k("kanban.pickedUp", { ref: card.reference })} ${k("kanban.position", { column: columns[columnIndex]?.title ?? "", n: index + 1, total: cardsIn(columnOf(card)).length })}`);
    } else if (event.key === "Enter") {
      onOpen?.(card);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const list = cardsIn(columnOf(card));
      const next = list[index + (event.key === "ArrowDown" ? 1 : -1)];
      if (next) cardRefs.current.get(next.id)?.focus();
    } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const nextColumn = columns[columnIndex + (event.key === "ArrowRight" ? 1 : -1)];
      const first = nextColumn ? cardsIn(nextColumn.id)[0] : undefined;
      if (first) cardRefs.current.get(first.id)?.focus();
    }
  };

  if (state === "forbidden") return <div data-slot="kanban-board" data-state="forbidden">{empty}</div>;
  if (state === "error") {
    return (
      <div data-slot="kanban-board" data-state="error" role="alert" className="flex items-center justify-between gap-3 rounded-card border border-status-danger-line bg-status-danger-soft p-4 text-small text-status-danger-ink">
        <span>{k("kanban.error")}</span>
        {onRetry ? (
          <Button variant="secondary" size="sm" onClick={onRetry}>
            {k("common.retry")}
          </Button>
        ) : null}
      </div>
    );
  }
  if (state === "loading") {
    return (
      <div data-slot="kanban-board" data-state="loading" className="flex gap-4 overflow-hidden" aria-busy>
        {[0, 1, 2].map((lane) => (
          <div key={lane} className="w-[296px] shrink-0 space-y-2 rounded-2xl bg-subtle p-2">
            {[0, 1, 2].map((row) => (
              <Skeleton key={row} className="h-24 w-full rounded-xl" />
            ))}
          </div>
        ))}
      </div>
    );
  }
  if (cards.length === 0 && empty) return <div data-slot="kanban-board" data-state="empty">{empty}</div>;

  const dragged = drag ? cards.find((card) => card.id === drag.cardId) : undefined;

  return (
    <div data-slot="kanban-board" data-state="ready" data-readonly={readOnly || undefined}>
      <p className="sr-only" role="status" aria-live="polite">
        {announce}
      </p>

      {/* Phone: one lane at a time, stage chips with counts. */}
      <div role="tablist" className="mb-3 flex gap-2 overflow-x-auto md:hidden">
        {columns.map((column) => (
          <PlainButton
            key={column.id}
            type="button"
            role="tab"
            aria-selected={phoneLane === column.id}
            onClick={() => setPhoneLane(column.id)}
            className={cn("inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-small font-medium", phoneLane === column.id ? "border-action/40 bg-action-soft text-action-ink" : "border-border-strong bg-card text-ink-2")}
          >
            {column.title} <span className="tabular-nums text-ink-3">{column.count}</span>
          </PlainButton>
        ))}
      </div>

      <div className="flex gap-4 overflow-x-auto pb-2 max-md:block">
        {columns.map((column, columnIndex) => {
          const list = cardsIn(column.id);
          const folded = compact && list.length === 0 && !opened.has(column.id);
          const isCollapsed = collapsed.has(column.id) || folded;
          const over = drag?.over === column.id && drag.from !== column.id;
          const blocked = drag ? !allowed(drag.from, column.id) : false;
          const overLimit = column.limit !== undefined && column.count > column.limit;
          const visible = list.slice(0, Math.max(pageSize, 0) || list.length);
          return (
            <section
              key={column.id}
              data-lane={column.id}
              aria-label={column.title}
              className={cn(
                "shrink-0 rounded-2xl bg-subtle p-2 transition-opacity",
                isCollapsed ? (compact ? "w-11 max-md:w-full" : "w-12") : compact ? "w-[264px] max-md:w-full" : "w-[296px] max-md:w-full",
                phoneLane !== column.id && "max-md:hidden",
                over && !blocked && "bg-action-soft outline-1 outline-dashed outline-action",
                drag && blocked && "opacity-50",
              )}
            >
              {isCollapsed ? (
                <>
                  <PlainButton type="button" aria-label={k("kanban.expand", { name: column.title })} onClick={() => {
                      setCollapsed((set) => (set.delete(column.id), new Set(set)));
                      setOpened((set) => new Set(set).add(column.id));
                    }} className={cn("flex h-full min-h-40 w-full gap-2 text-small font-semibold [writing-mode:vertical-rl]", compact ? "items-center justify-start py-3" : "flex-col items-center py-2", folded && "max-md:hidden")}>
                    {column.title} <span className="tabular-nums text-ink-3">{column.count}</span>
                  </PlainButton>
                  {/* A phone shows one lane at a time, so a lane with nothing in it still says so. */}
                  {folded ? <div className="flex h-24 items-center justify-center rounded-xl border border-dashed border-border text-caption text-ink-3 md:hidden">{k("kanban.noItems", { things: noun })}</div> : null}
                </>
              ) : (
                <>
                  <header className="flex h-10 items-center gap-2 px-1">
                    <span aria-hidden className={cn("size-2 shrink-0 rounded-full", STATUS_CLASSES[column.family].solid)} />
                    <h3 className="min-w-0 truncate text-small font-semibold">{column.title}</h3>
                    <span className={cn("text-caption tabular-nums", overLimit ? "text-status-warning-ink" : "text-ink-3")}>{column.limit !== undefined ? `${column.count} / ${column.limit}` : column.count}</span>
                    {column.total && !compact ? <span className="ms-auto text-caption tabular-nums text-ink-2">{column.total}</span> : <span className="ms-auto" />}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label={k("kanban.laneMenu", { name: column.title })}>
                          <EllipsisVertical aria-hidden />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => setCollapsed((set) => new Set(set).add(column.id))}>{k("kanban.collapse")}</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </header>
                  {/* A narrow lane has no room for the sum beside its name: it stands under it. */}
                  {column.total && compact ? <p className="-mt-2 px-1 pb-1 ps-5 text-caption tabular-nums text-ink-3">{column.total}</p> : null}
                  {blocked && drag ? <p className="px-1 pb-1 text-caption text-ink-3">{k("kanban.notAllowed", { stage: columns.find((item) => item.id === drag.from)?.title ?? "" })}</p> : null}
                  <div role="list" className="space-y-2">
                    {visible.map((card, index) => (
                      <KanbanCard
                        key={card.id}
                        card={{ ...card, columnId: column.id }}
                        columns={columns}
                        readOnly={readOnly}
                        lifted={drag?.cardId === card.id}
                        onOpen={onOpen}
                        onMoveTo={(item, to) => void commit(item.id, to, cardsIn(to).length)}
                        onPointerDown={pointerDown(card)}
                        onKeyDown={keyDown(card, columnIndex, index)}
                        registerRef={(node) => (node ? cardRefs.current.set(card.id, node) : cardRefs.current.delete(card.id))}
                        tabIndex={index === 0 ? 0 : -1}
                        compact={compact}
                      />
                    ))}
                    {list.length === 0 ? <div className="flex h-24 items-center justify-center rounded-xl border border-dashed border-border text-caption text-ink-3">{k("kanban.noItems", { things: noun })}</div> : null}
                  </div>
                  {onMore && column.count > list.length ? (
                    <Button variant="ghost" size="sm" className="mt-2 w-full" onClick={() => onMore(column.id)}>
                      {k("kanban.showMore", { n: Math.min(pageSize, column.count - list.length) })}
                    </Button>
                  ) : null}
                </>
              )}
            </section>
          );
        })}
      </div>

      {drag && dragged ? (
        <div aria-hidden className="pointer-events-none fixed z-[100] w-[272px] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-card p-3 text-small opacity-90 shadow-e3" style={{ left: drag.x, top: drag.y }}>
          <span className="font-mono text-caption text-ink-3">{dragged.reference}</span>
          <p className="font-medium">{dragged.title}</p>
        </div>
      ) : null}
    </div>
  );
}

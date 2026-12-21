"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/port/ui";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { STATUS_CLASSES, type StatusEntry } from "@/lib/status-registry";
import { StepRail, type StepRailStep } from "@/components/common/step-rail";
import { StatusMark } from "./status-mark";
import { useKitText } from "./kit-text";
import type { PatternState } from "./types";

export interface StatusTimelineEntry {
  id: string;
  /** ISO time, for the machine-readable `<time>`. */
  at: string;
  /** The relative time the page words ("2 hours ago"); `atTitle` is the exact time on hover. */
  atDisplay: string;
  atTitle?: string;
  /** The day group heading ("Today", "2 Dec 2026"); entries with the same `day` sit together. */
  day?: string;
  kind: "status" | "person" | "event" | "planned";
  actor?: { name: string; avatarUrl?: string };
  text: React.ReactNode;
  status?: StatusEntry;
  /** "Web till", "Portal", "System". */
  channel?: string;
  detail?: React.ReactNode;
  href?: { label: string; url: string };
  thumbs?: { id: string; url: string; alt: string }[];
}

export type StatusStep = StepRailStep;

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2);

/** K14 StatusTimeline: a record's history (`list`) or its status tracker (`steps`). */
export function StatusTimeline({
  variant = "list",
  entries = [],
  steps = [],
  title,
  filter,
  onFilterChange,
  onAddNote,
  newestFirst = true,
  onToggleOrder,
  onMore,
  moreCount,
  state = "ready",
  onRetry,
  className,
}: {
  variant?: "list" | "steps";
  entries?: StatusTimelineEntry[];
  steps?: StatusStep[];
  /** The card title ("History"); omit to draw the rail bare (inside a drawer). */
  title?: string;
  /** Shows the All · Status · Notes switch when set. */
  filter?: "all" | "status" | "notes";
  onFilterChange?: (filter: "all" | "status" | "notes") => void;
  onAddNote?: (text: string) => Promise<void> | void;
  newestFirst?: boolean;
  onToggleOrder?: () => void;
  onMore?: () => void;
  moreCount?: number;
  state?: PatternState;
  onRetry?: () => void;
  className?: string;
}) {
  const k = useKitText();
  const [note, setNote] = React.useState("");
  const [saving, setSaving] = React.useState(false);

  if (variant === "steps") return <StepRail steps={steps} className={className} />;

  const planned = entries.filter((entry) => entry.kind === "planned");
  const past = entries.filter((entry) => entry.kind !== "planned");
  const days: { day: string; items: StatusTimelineEntry[] }[] = [];
  for (const entry of past) {
    const day = entry.day ?? "";
    const group = days.find((candidate) => candidate.day === day);
    if (group) group.items.push(entry);
    else days.push({ day, items: [entry] });
  }

  let content: React.ReactNode;
  if (state === "loading") {
    content = (
      <div className="space-y-4" aria-busy>
        {[0, 1, 2, 3].map((row) => (
          <div key={row} className="flex gap-3">
            <Skeleton className="size-6 rounded-full" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-1/4" />
            </div>
          </div>
        ))}
      </div>
    );
  } else if (state === "error") {
    content = (
      <div role="alert" className="flex items-center justify-between gap-3 text-small text-status-danger-ink">
        <span>{k("timeline.error")}</span>
        {onRetry ? (
          <Button variant="secondary" size="sm" onClick={onRetry}>
            {k("common.retry")}
          </Button>
        ) : null}
      </div>
    );
  } else if (entries.length === 0) {
    content = <p className="text-small text-ink-3">{k("timeline.empty")}</p>;
  } else {
    const ordered = newestFirst ? days : [...days].reverse().map((group) => ({ ...group, items: [...group.items].reverse() }));
    content = (
      <div className="space-y-5">
        {planned.length > 0 ? (
          <section>
            <h4 className="mb-2 text-caption text-ink-3">{k("timeline.next")}</h4>
            <ol className="space-y-3">
              {planned.map((entry) => (
                <li key={entry.id} data-kind="planned" className="flex gap-3 text-ink-3">
                  <span aria-hidden className="mt-0.5 size-6 shrink-0 rounded-full border-2 border-dashed border-border-strong" />
                  <div className="min-w-0">
                    <p className="text-body">{entry.text}</p>
                    <p className="text-caption">{entry.atDisplay}</p>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        ) : null}
        {ordered.map((group) => (
          <section key={group.day}>
            {group.day ? <h4 className="mb-2 text-caption text-ink-3">{group.day}</h4> : null}
            <ol className="relative space-y-4 before:absolute before:inset-y-3 before:start-3 before:w-0.5 before:-translate-x-1/2 before:bg-border before:content-['']">
              {group.items.map((entry) => (
                <li key={entry.id} data-kind={entry.kind} className="relative flex gap-3">
                  <Marker entry={entry} />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body">
                      <span>{entry.actor ? <strong className="font-semibold">{entry.actor.name} </strong> : null}{entry.text}</span>
                      {entry.status ? <StatusMark entry={entry.status} look="cell" /> : null}
                    </p>
                    <p className="text-caption text-ink-3">
                      <time dateTime={entry.at} title={entry.atTitle}>
                        {entry.atDisplay}
                      </time>
                      {entry.channel ? ` · ${entry.channel}` : ""}
                    </p>
                    {entry.detail ? <p className="mt-1 line-clamp-3 text-small text-ink-2">{entry.detail}</p> : null}
                    {entry.thumbs?.length ? (
                      <div className="mt-2 flex gap-2">
                        {entry.thumbs.map((thumb) => (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img key={thumb.id} src={thumb.url} alt={thumb.alt} className="size-12 rounded-lg border border-border object-cover" />
                        ))}
                      </div>
                    ) : null}
                    {entry.href ? (
                      <a href={entry.href.url} className="text-small text-action-ink underline-offset-4 hover:underline">
                        {entry.href.label}
                      </a>
                    ) : null}
                  </div>
                </li>
              ))}
            </ol>
          </section>
        ))}
        {onMore && moreCount ? (
          <Button variant="quiet" size="sm" onClick={onMore}>
            {k("timeline.showMore", { n: moreCount })}
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <section data-slot="status-timeline" data-variant="list" data-state={state} className={cn(title && "rounded-card border border-border bg-card p-4 shadow-card", className)}>
      {title || filter || onToggleOrder ? (
        <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
          {title ? <h3 className="text-title-3">{title}</h3> : <span />}
          <div className="flex items-center gap-2">
            {filter && onFilterChange ? (
              <Tabs value={filter} onValueChange={(next) => onFilterChange(next as "all" | "status" | "notes")}>
                <TabsList>
                  <TabsTrigger value="all">{k("timeline.all")}</TabsTrigger>
                  <TabsTrigger value="status">{k("timeline.status")}</TabsTrigger>
                  <TabsTrigger value="notes">{k("timeline.notes")}</TabsTrigger>
                </TabsList>
              </Tabs>
            ) : null}
            {onToggleOrder ? (
              <Button variant="quiet" size="sm" onClick={onToggleOrder}>
                {newestFirst ? k("timeline.oldestFirst") : k("timeline.newestFirst")}
              </Button>
            ) : null}
          </div>
        </header>
      ) : null}
      {onAddNote ? (
        <form
          className="mb-4 flex gap-2"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!note.trim()) return;
            setSaving(true);
            try {
              await onAddNote(note.trim());
              setNote("");
            } finally {
              setSaving(false);
            }
          }}
        >
          <Input aria-label={k("timeline.addNote")} placeholder={k("timeline.addNote")} value={note} onChange={(event) => setNote(event.target.value)} />
          <Button type="submit" variant="secondary" loading={saving} disabled={!note.trim()}>
            {k("timeline.post")}
          </Button>
        </form>
      ) : null}
      {content}
    </section>
  );
}

/** The 24px marker: a status icon on its family's soft circle, an avatar for a person, a neutral dot for an event. */
function Marker({ entry }: { entry: StatusTimelineEntry }) {
  if (entry.kind === "status" && entry.status) {
    const classes = STATUS_CLASSES[entry.status.family];
    const Icon = entry.status.icon;
    return (
      <span aria-hidden className={cn("relative z-10 flex size-6 shrink-0 items-center justify-center rounded-full", classes.soft, classes.ink)}>
        <Icon className="size-3.5" />
      </span>
    );
  }
  if (entry.kind === "person" && entry.actor) {
    return (
      <Avatar className="relative z-10 size-6 shrink-0">
        {entry.actor.avatarUrl ? <AvatarImage src={entry.actor.avatarUrl} alt="" /> : null}
        <AvatarFallback className="text-micro">
          {initials(entry.actor.name)}
        </AvatarFallback>
      </Avatar>
    );
  }
  return (
    <span aria-hidden className="relative z-10 flex size-6 shrink-0 items-center justify-center">
      <span className="size-2 rounded-full bg-border-strong" />
    </span>
  );
}

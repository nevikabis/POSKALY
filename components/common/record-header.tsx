import * as React from "react";

import { cn } from "@/lib/utils";
import { HeaderActions, type HeaderMore, type HeaderSecondary } from "@/components/common/header-actions";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";

export interface RecordHeaderProps {
  /** The record's name; rendered as the one <h1>. */
  title: React.ReactNode;
  /** A colourful avatar for a person or business: the picture, else initials on a colour picked from the name. */
  avatar?: {
    name: string;
    image?: string | null;
    /** The text shown when there is no picture; defaults to the first letters of `name`. */
    initials?: string;
    /** The picture's alternative text; defaults to empty (the title beside it names the record). */
    alt?: string;
  };
  /** A 56px product thumb or object tile, used instead of `avatar`. */
  thumb?: React.ReactNode;
  /** The status pill beside the title. */
  status?: React.ReactNode;
  /**
   * One line in Ink 2 under the title (a code, a branch, a date); truncates. Given as a list, the parts that are empty
   * are left out and the rest are joined with a dot, so a record with no phone shows no gap.
   */
  meta?: React.ReactNode | readonly React.ReactNode[];
  /** At most two Secondary actions, by type (a third does not compile), before the menu and the Primary. */
  secondary?: HeaderSecondary;
  /** @deprecated The old way in, as a node, drawn in the same cluster after `secondary`; move callers to `secondary` (typed to two buttons). */
  actions?: React.ReactNode;
  /** The ⋯ menu: its entries, or a node the caller built. What is not the next step goes here. */
  more?: HeaderMore;
  /** The one Primary button, the record's next step ("Record bill", "Sell again"); full width at phone size. */
  primary?: React.ReactNode;
  /** Under the header: the stat strip, then tabs. */
  children?: React.ReactNode;
  className?: string;
}

function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  const first = Array.from(words[0])[0] ?? "";
  const last = words.length > 1 ? (Array.from(words[words.length - 1])[0] ?? "") : "";
  return `${first}${last}`;
}

/** The meta line's parts that have something to show. */
export function metaParts(meta: RecordHeaderProps["meta"]): React.ReactNode[] {
  const parts: readonly React.ReactNode[] = Array.isArray(meta) ? meta : [meta];
  return parts.filter((part) => part !== undefined && part !== null && part !== false && part !== "");
}

/**
 * The header of a record page (DESIGN 4.7, archetype A2, B2): a 56px colourful avatar or thumb, Title 1, a status pill,
 * one meta line with its empty parts left out, and the same action rules as the page header (the next step is the
 * Primary, the rest is in ⋯). The stat strip and tabs go in `children`; the facts live in the rail (`RecordLayout`),
 * and a fact shown here or in the strip is never repeated there.
 */
function RecordHeader({
  title,
  avatar,
  thumb,
  status,
  meta,
  secondary,
  actions,
  more,
  primary,
  children,
  className,
}: RecordHeaderProps) {
  const metaLine = metaParts(meta);
  return (
    <header data-slot="record-header" className={cn("min-w-0", className)}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="flex min-w-0 flex-1 basis-64 items-center gap-4">
          {thumb ? (
            <div className="size-14 shrink-0 overflow-hidden rounded-card">{thumb}</div>
          ) : avatar ? (
            <Avatar className="size-14">
              {avatar.image ? <AvatarImage src={avatar.image} alt={avatar.alt ?? ""} /> : null}
              <AvatarFallback seed={avatar.name} className="text-title-3 font-semibold">
                {avatar.initials ?? initialsOf(avatar.name)}
              </AvatarFallback>
            </Avatar>
          ) : null}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="min-w-0 break-words text-title-1 text-ink">{title}</h1>
              {status ? <div className="flex shrink-0 items-center">{status}</div> : null}
            </div>
            {metaLine.length > 0 ? (
              <p className="mt-1 truncate text-body text-ink-2">
                {metaLine.map((part, index) => (
                  <React.Fragment key={index}>
                    {index > 0 ? " · " : null}
                    {part}
                  </React.Fragment>
                ))}
              </p>
            ) : null}
          </div>
        </div>
        <HeaderActions slot="record-header-actions" secondary={secondary} actions={actions} more={more} primary={primary} />
      </div>
      {children ? <div className="mt-5">{children}</div> : null}
    </header>
  );
}

export { RecordHeader };

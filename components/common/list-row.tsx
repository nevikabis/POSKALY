import * as React from "react";
import { ChevronRight } from "@/components/icons/i/chevron-right";

import { cn } from "@/lib/utils";
import { IconTile, type IconTileTone } from "@/components/common/icon-tile";

export interface ListGroupProps {
  /** A small heading above the card (the phone's group title). */
  title?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}

/** A card of rows split by hairlines: the phone's grouped list. Put `ListRow`s (or toggle rows) inside. */
function ListGroup({ title, children, className }: ListGroupProps) {
  const titleId = React.useId();
  return (
    <section
      data-slot="list-group"
      aria-labelledby={title ? titleId : undefined}
      className={cn("min-w-0", className)}
    >
      {title ? (
        <h2 id={titleId} className="mb-2 px-1 text-caption font-medium text-ink-3">
          {title}
        </h2>
      ) : null}
      <div className="divide-y divide-border overflow-hidden rounded-card bg-card shadow-card">
        {children}
      </div>
    </section>
  );
}

export interface ListRowRenderProps {
  className: string;
  children: React.ReactNode;
  "data-slot": string;
}

export interface ListRowProps {
  /** A lucide icon element for the 32px tile at the start. */
  icon?: React.ReactNode;
  /** Category colour or status family of the tile; neutral by default. */
  tone?: IconTileTone;
  title: React.ReactNode;
  /** One line in Ink 2 under the title. */
  description?: React.ReactNode;
  /** At the end: a value, a badge, a switch. */
  trailing?: React.ReactNode;
  /** Makes the row a plain link. */
  href?: string;
  /** Makes the row a button. */
  onClick?: React.MouseEventHandler<HTMLElement>;
  /**
   * Render the row with your own link, for example the app's router link:
   * `render={(p) => <Link href="/x" {...p} />}`. Spread `p` so the row's look and content arrive.
   */
  render?: (props: ListRowRenderProps) => React.ReactElement;
  /** The chevron at the end; defaults to on when the row navigates or acts. */
  chevron?: boolean;
  className?: string;
}

const ROW =
  "flex min-h-14 w-full min-w-0 items-center gap-3 px-4 py-2 text-start";
const INTERACTIVE =
  "cursor-pointer transition-colors duration-(--motion-fast) ease-standard hover:bg-subtle active:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

/**
 * One row of a grouped list (DESIGN 3.10, the phone's ListRow): a 32px icon tile, title (body, medium), one line in
 * Ink 2, a trailing value or control, and a chevron when the row goes somewhere. At least 56px tall.
 */
function ListRow({
  icon,
  tone = "neutral",
  title,
  description,
  trailing,
  href,
  onClick,
  render,
  chevron,
  className,
}: ListRowProps) {
  const interactive = Boolean(href || onClick || render);
  const showChevron = chevron ?? interactive;
  const content = (
    <>
      {icon ? <IconTile icon={icon} tone={tone} size="sm" /> : null}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body font-medium text-ink">{title}</span>
        {description ? (
          <span className="block truncate text-small text-ink-2">{description}</span>
        ) : null}
      </span>
      {trailing ? (
        <span className="flex shrink-0 items-center gap-2 text-body text-ink-2">{trailing}</span>
      ) : null}
      {showChevron ? (
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-ink-3 rtl:rotate-180" />
      ) : null}
    </>
  );
  const classes = cn(ROW, interactive && INTERACTIVE, className);

  if (render) return render({ className: classes, children: content, "data-slot": "list-row" });
  if (href) {
    return (
      <a data-slot="list-row" href={href} onClick={onClick} className={classes}>
        {content}
      </a>
    );
  }
  if (onClick) {
    // A whole-row button, not a Button part (no pill, no variant): created here so the row owns its own look.
    return React.createElement(
      "button",
      { "data-slot": "list-row", type: "button", onClick, className: classes },
      content,
    );
  }
  return (
    <div data-slot="list-row" className={classes}>
      {content}
    </div>
  );
}

export { ListGroup, ListRow };

import type { ReactNode } from "react";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import Link from "@/components/language/link";
import { IconTile } from "@/components/common/icon-tile";

export interface HubListItem {
  id: string;
  href: string;
  icon: ReactNode;
  title: string;
  description: string;
  /** A short figure at the row's end, before the chevron ("9 of 15 ready"), so it is not part of the description. */
  meta?: string;
}

/**
 * A hub of pages as rows (back-office plan B1 and P-B-8, D-56): one card, two columns from 768, each row 56 high with
 * a 32 icon tile, the title, one line under it (cut with an ellipsis) and a chevron. It replaces a wall of equal cards:
 * the rows read as a list to scan and the whole row is the link. `testIdPrefix` names each row's test hook. `wrap`: the
 * line under the title may take two lines instead of being cut, for a hub whose descriptions are sentences.
 */
export function HubList({ items, testIdPrefix, label, wrap = false }: { items: readonly HubListItem[]; testIdPrefix: string; label: string; wrap?: boolean }) {
  return (
    <nav aria-label={label} className="overflow-hidden rounded-card border border-border bg-card shadow-card">
      <ul className="grid md:grid-cols-2 md:[&>li:nth-child(odd)]:border-e md:[&>li:nth-child(odd)]:border-border">
        {items.map((item) => (
          <li key={item.id} className="border-b border-border last:border-b-0 md:[&:nth-last-child(2):nth-child(odd)]:border-b-0">
            <Link
              href={item.href}
              data-testid={`${testIdPrefix}-${item.id}`}
              className="group flex min-h-14 items-center gap-3 px-4 py-2 transition-colors hover:bg-subtle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            >
              <IconTile size="sm" icon={item.icon} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body font-medium text-foreground">{item.title}</span>
                <span className={wrap ? "line-clamp-2 text-small text-ink-2" : "block truncate text-small text-ink-2"}>{item.description}</span>
              </span>
              {item.meta ? <span className="shrink-0 text-caption tabular-nums text-ink-3">{item.meta}</span> : null}
              <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-3 rtl:rotate-180" />
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

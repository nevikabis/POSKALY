/**
 * The header's back arrow: the pages visited in this tab, so the arrow can
 * return to the page this one was opened from rather than step through every
 * filter the page pushed into the address bar.
 *
 * Entries are app paths without the locale prefix (`/sales?status=paid`), so a
 * language switch is not a page of its own.
 */

import type { NavGroup } from "@/lib/navigation/nav";

/** The top of the app: nothing to go back to from here. */
export const HOME_PATH = "/dashboard";

/** How many pages the trail keeps; older ones fall off the front. */
const TRAIL_LIMIT = 50;

function pathOf(url: string): string {
  const query = url.indexOf("?");
  return query === -1 ? url : url.slice(0, query);
}

/**
 * The trail after `url` is shown. The same page again (a new query) replaces
 * its entry, so the arrow returns to the page as last seen; the page before
 * the current one means the visitor went back, so the current one drops off.
 */
export function nextBackTrail(trail: readonly string[], url: string): string[] {
  const path = pathOf(url);
  const last = trail.at(-1);
  if (last !== undefined && pathOf(last) === path) return [...trail.slice(0, -1), url];
  const before = trail.at(-2);
  if (before !== undefined && pathOf(before) === path) return [...trail.slice(0, -2), url];
  return [...trail, url].slice(-TRAIL_LIMIT);
}

/**
 * Where the arrow goes when the tab has no earlier page (a link opened in a
 * new tab, a reload): the closest menu entry above `path`, else the dashboard.
 * `/reports/sales` → `/reports`, `/products/:id/edit` → `/products`.
 */
export function backFallbackHref(path: string, groups: readonly NavGroup[]): string {
  let best = "";
  const walk = (entries: NavGroup["items"]) => {
    for (const entry of entries) {
      if (entry.href.length > best.length && entry.href !== path && path.startsWith(`${entry.href}/`)) {
        best = entry.href;
      }
      if (entry.items?.length) walk(entry.items);
    }
  };
  for (const group of groups) walk(group.items);
  return best || HOME_PATH;
}

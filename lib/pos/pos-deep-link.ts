/**
 * The till opened at one of its dialogs from a link (cashier dashboard audit,
 * R1 and R4): "Close shift" opens the drawer at the count, "Held orders" the
 * held list, "Return or reprint" the till's sales, a quotation's "Open in POS"
 * the quotation (docs/QUOTATION_PLAN.md §4.6, `?open=quotation&id=…`). Read from the address bar
 * once and taken off it, so a reload or Back does not open the dialog again.
 * The POS document is kept by the service worker for an outage, so this is
 * read in the browser, never by the page on the server.
 *
 * Restaurant → Tables (v1.1, CG-TB in Posmic) opens the till's tables at a tab (`?open=tab&tab=<id>`) or at a table, as a
 * tap there would (`?open=table&table=<id>`). The counter takes its own intents and the tables theirs
 * (`takePosIntent(kinds)`), so neither takes the other's off the address bar.
 */

/** The counter's intents: the terminal's dialogs and its cart. */
export const POS_INTENTS = ["close", "held", "sales", "quotation", "kiosk"] as const;
/** The restaurant till's intents: its tables. */
export const TABLE_INTENTS = ["tab", "table"] as const;
const ALL_INTENTS = [...POS_INTENTS, ...TABLE_INTENTS] as const;
export type PosIntentKind = (typeof ALL_INTENTS)[number];

export interface PosIntent {
  open: PosIntentKind;
  /** The drawer's register, for "close": a device standing at another register opens nothing. */
  register: string | null;
  /** The quotation, for "quotation" only. */
  id?: string;
  /** The tab to open, on "tab" only (null when it is no id). */
  tab?: string | null;
  /** The table to tap, on "table" only (null when it is no id). */
  table?: string | null;
  /** The receipt number the Sales box opens at (a sale page's "Return"), on "sales" only (null: none). */
  find?: string | null;
}

/** What a tables link asks the restaurant till for. */
export type TableLink = { kind: "tab"; id: string } | { kind: "table"; id: string };

/** A record's id as a link names it (24 hex), lower-cased; null for anything else. */
function idOf(value: string | null): string | null {
  return value && /^[0-9a-f]{24}$/i.test(value) ? value.toLowerCase() : null;
}

/** The till's link that opens its Sales box at one sale (by its receipt number), to return from it. */
export function returnSalePath(number: string): string {
  return `/pos?${new URLSearchParams({ open: "sales", find: number }).toString()}`;
}

/** The till's link that opens a tab on its tables. */
export function openTabPath(tabId: string): string {
  return `/pos?${new URLSearchParams({ open: "tab", tab: tabId }).toString()}`;
}

/** The till's link that taps a table on its tables (a free one opens a tab there). */
export function openTablePath(tableId: string): string {
  return `/pos?${new URLSearchParams({ open: "table", table: tableId }).toString()}`;
}

export function parsePosIntent(search: string): PosIntent | null {
  const params = new URLSearchParams(search);
  const open = params.get("open");
  if (!open || !(ALL_INTENTS as readonly string[]).includes(open)) return null;
  const id = params.get("id")?.trim() || null;
  // A quotation without its id opens nothing.
  if (open === "quotation" && !id) return null;
  return {
    open: open as PosIntentKind,
    register: params.get("register") || null,
    ...(open === "quotation" && id ? { id } : {}),
    ...(open === "sales" ? { find: params.get("find")?.trim().slice(0, 60) || null } : {}),
    ...(open === "tab" ? { tab: idOf(params.get("tab")) } : {}),
    ...(open === "table" ? { table: idOf(params.get("table")) } : {}),
  };
}

/** The tab or table an intent names; null for any other intent, or one that names no id. */
export function tableLinkOf(intent: PosIntent | null): TableLink | null {
  if (intent?.open === "tab" && intent.tab) return { kind: "tab", id: intent.tab };
  if (intent?.open === "table" && intent.table) return { kind: "table", id: intent.table };
  return null;
}

/**
 * The intent in the address bar, removed from it; null when there is none. Only an intent of `kinds` is taken (the
 * counter's by default); another stays in the address bar for whoever takes it.
 */
export function takePosIntent(kinds: readonly PosIntentKind[] = POS_INTENTS): PosIntent | null {
  if (typeof window === "undefined") return null;
  const intent = parsePosIntent(window.location.search);
  if (!intent || !kinds.includes(intent.open)) return null;
  try {
    const url = new URL(window.location.href);
    for (const name of ["open", "register", "id", "tab", "table", "find"]) url.searchParams.delete(name);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // The dialog still opens; the address bar keeps the link.
  }
  return intent;
}

/** The tables link in the address bar, taken off it; null when there is none. */
export function takeTableLink(): TableLink | null {
  return tableLinkOf(takePosIntent(TABLE_INTENTS));
}

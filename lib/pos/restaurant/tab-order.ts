import type { ContractBody, restaurantTabsAddContract } from "@/lib/restaurant/contracts";
import type { TabOrderLineView, TabOrderView } from "@/lib/restaurant/restaurant-view";
import { nameWithModifiers, type POSCartItem, type POSProduct, type POSRestaurantSettings } from "@/lib/pos/pos-types";
import type { PosIntent } from "@/lib/pos/pos-deep-link";
import type { TabSummary } from "@/lib/pos/restaurant/tables-model";

/**
 * W5-T1: a table's order worked on the till's own counter parts ("Add items on the same till", COUNTER-2 §5). The order is a
 * restaurant tab on the server (a sale draft); the till keeps only this round's new items until they are sent, and pays the
 * tab through its draft (`POST /api/restaurant/tabs/:id/pay`, `createSale({ draftId })`). Type-only imports: pure.
 */

export type TillTab = TabOrderView;
export type TillTabLine = TabOrderLineView;

/** Where the till stands in an order: adding this round's items, or reviewing the whole order and paying it. */
export type TabOrderPhase = "add" | "review";

/** The till's two screens at a restaurant. */
export type TillMode = "tables" | "counter";

/** The order's lines that count: every line not voided, in the order they were taken. */
export function liveLines(tab: Pick<TillTab, "lines">): TillTabLine[] {
  return tab.lines.filter((line) => line.status !== "void").sort((a, b) => a.position - b.position);
}

/** The order's lines already sent to the kitchen (or taken, for an item no station makes): what "already ordered" counts. */
export function orderedQty(tab: Pick<TillTab, "lines">): number {
  return liveLines(tab).reduce((sum, line) => sum + line.qty, 0);
}

type TabLineInput = ContractBody<typeof restaurantTabsAddContract>["lines"][number];

/** This round's items as the tab takes them (`POST /tabs/:id/lines`): the item, its variant, how many, its note. */
export function roundLinesOf(round: readonly POSCartItem[]): TabLineInput[] {
  return round.map((item) => ({
    productId: item.productId,
    variantId: item.variantId ?? null,
    qty: item.quantity,
    ...(item.lineNote ? { note: item.lineNote } : {}),
    // rst-t1: the options by id; the server prices them and refuses a required group left out.
    ...(item.modifiers?.length ? { modifiers: item.modifiers.map((modifier) => ({ optionId: modifier.optionId })) } : {}),
  }));
}

/** One item as an add took it: its cart id, how many, its note as sent, and its name (to say which one it was). */
export interface TakenItem {
  id: string;
  name: string;
  quantity: number;
  note: string | null;
}

/** What an add put on the order: the round's items as they were sent. */
export type RoundTaken = readonly TakenItem[];

/** This round as an add takes it: what `roundLinesOf` sends of each item, kept by its cart id. */
export function roundTaken(round: readonly POSCartItem[]): TakenItem[] {
  return round.map((item) => ({ id: item.id, name: nameWithModifiers(item.variantName ? `${item.name} · ${item.variantName}` : item.name, item.modifiers), quantity: item.quantity, note: item.lineNote || null }));
}

/**
 * This round less what an add already put on the order: each item at the quantity not yet taken, one wholly taken left out.
 * An item added, or added to, while the add was on its way stays in the round for the next one.
 */
export function roundLess(round: readonly POSCartItem[], taken: ReadonlyArray<Pick<TakenItem, "id" | "quantity">>): POSCartItem[] {
  const gone = new Map<string, number>();
  for (const item of taken) gone.set(item.id, (gone.get(item.id) ?? 0) + item.quantity);
  return round.flatMap((item) => {
    const went = gone.get(item.id) ?? 0;
    if (went <= 0) return [item];
    // Weighed items carry decimals: the difference is rounded to the unit's own places, never left as float dust.
    const left = Number((item.quantity - went).toFixed(Math.max(0, item.unit.decimals)));
    return left > 0 ? [{ ...item, quantity: left }] : [];
  });
}

/**
 * The items of an add the round no longer holds as the add took them: removed, cut to fewer, or with another note (the
 * note is part of what was sent, so an edited one is not the item the add carried). None: nothing of it was taken back,
 * and the same request may go again. An item added to since is not taken back.
 */
export function takenBack(round: readonly POSCartItem[], taken: RoundTaken): TakenItem[] {
  const held = new Map(round.map((item) => [item.id, item] as const));
  return taken.filter((item) => {
    const now = held.get(item.id);
    return !now || now.quantity < item.quantity || (now.lineNote || null) !== item.note;
  });
}

/**
 * The order's items held to send later, once they are all that is left to send (nothing new in the round, nothing else
 * waiting): Send then sends them by name, as the server asks ("send now"). Null while anything else goes first.
 */
export function heldToSend(tab: Pick<TillTab, "lines" | "unsentCount">, round: readonly POSCartItem[]): string[] | null {
  if (round.length > 0 || tab.unsentCount > 0) return null;
  const held = tab.lines.filter((line) => line.status === "open" && line.held).map((line) => line.id);
  return held.length > 0 ? held : null;
}

/**
 * What Send to kitchen sends: this round's items and the order's items not yet sent. Items held to send later wait while
 * anything else goes; when they are all that is left they are what Send sends (`heldToSend`), since the server pays no
 * order with an item that never went to the kitchen.
 */
export function sendCount(tab: Pick<TillTab, "unsentCount" | "heldCount">, round: readonly POSCartItem[]): number {
  const fresh = round.reduce((sum, item) => sum + item.quantity, 0) + tab.unsentCount;
  return fresh > 0 ? fresh : tab.heldCount;
}

/**
 * Why the order cannot be paid yet; null when it can. The server's own rule (`assertTabPayable`): no line still `open`,
 * held to send later or not.
 */
export type PayBlock = "round" | "unsent" | "held" | "empty";

export function payBlockOf(tab: Pick<TillTab, "lines" | "unsentCount" | "heldCount">, round: readonly POSCartItem[]): PayBlock | null {
  if (round.length > 0) return "round";
  if (tab.unsentCount > 0) return "unsent";
  if (tab.heldCount > 0) return "held";
  if (liveLines(tab).length === 0) return "empty";
  return null;
}

const TAB_ROW_PREFIX = "tab-line-";

/** The review's row for an order line: the cart id `tabCartOf` gives it. */
export function tabCartRowId(lineId: string): string {
  return `${TAB_ROW_PREFIX}${lineId}`;
}

/** The order line a review row stands for; null for an id that is not a review row's. */
export function tabLineIdOf(rowId: string): string | null {
  return rowId.startsWith(TAB_ROW_PREFIX) ? rowId.slice(TAB_ROW_PREFIX.length) : null;
}

/** How a line stands for taking it off the order: not yet sent, or in the kitchen (a void slip, a reason, the right to void). */
export type RemovableState = "open" | "sent";

/**
 * The review's rows that can be taken off the order (RC-2), by row id: an item not yet sent or one the kitchen has. A line
 * already voided or sold with the tab is not offered.
 */
export function removableRows(tab: Pick<TillTab, "lines">): Record<string, RemovableState> {
  const rows: Record<string, RemovableState> = {};
  for (const line of liveLines(tab)) if (line.status === "open" || line.status === "sent") rows[tabCartRowId(line.id)] = line.status;
  return rows;
}

/**
 * The review row a product card's Remove or One fewer acts on (RC-7b): the product's last line that can come off the order,
 * so a card answers with the same removal as the row (a reason and an approval for an item the kitchen has). Null when no
 * line of the product can: the card then offers neither.
 */
export function removableRowOf(cart: readonly { id: string; productId: string; quantity: number }[], removable: Readonly<Record<string, RemovableState>> | undefined, productId: string): { rowId: string; quantity: number } | null {
  if (!removable) return null;
  for (let i = cart.length - 1; i >= 0; i--) {
    const line = cart[i]!;
    if (line.productId === productId && removable[line.id]) return { rowId: line.id, quantity: line.quantity };
  }
  return null;
}

/**
 * The order's lines as the counter's cart, for its review: each at its price as taken (options included), with its picture,
 * unit and kind from the till's catalogue. They only draw. What the order comes to (its tax, a tax-exempt customer, an offer,
 * a combo's parts) is the server's bill (`POST /api/restaurant/tabs/:id/bill`), which the review shows and the payment
 * charges; the server sells the tab's own lines (the pay body's `lines` are left empty). A line whose item the catalogue no
 * longer holds keeps its name and its price as taken.
 */
export function tabCartOf(tab: Pick<TillTab, "lines">, catalogue: readonly POSProduct[]): POSCartItem[] {
  const byId = new Map(catalogue.map((product) => [product._id, product] as const));
  return liveLines(tab).map((line) => {
    const product = byId.get(line.productId);
    const variant = line.variantId ? product?.variants.find((entry) => entry._id === line.variantId) : undefined;
    const options = line.modifiers.map((modifier) => modifier.name).filter(Boolean);
    return {
      id: tabCartRowId(line.id),
      productId: line.productId,
      ...(line.variantId ? { variantId: line.variantId } : {}),
      kind: product?.kind ?? "stock",
      name: line.name,
      ...(variant?.name ? { variantName: variant.name } : options.length > 0 ? { variantName: options.join(", ") } : {}),
      price: line.unitPrice,
      listPrice: line.unitPrice,
      shelfPrice: line.unitPrice,
      quantity: line.qty,
      unit: product?.unit ?? { name: "", symbol: "", decimals: 0 },
      ...(variant?.image || product?.images?.[0] ? { image: variant?.image || product?.images?.[0] } : {}),
      maxStock: line.qty,
      ...(line.note ? { lineNote: line.note } : {}),
      taxGroupId: product?.taxGroupId ?? null,
      chargeTax: product?.chargeTax ?? true,
    } satisfies POSCartItem;
  });
}

/** A line picked to move off the order, and how many of it. */
export interface PickedQty {
  lineId: string;
  qty: number;
}

/** A split must leave something on the order it splits: at least one unit of a line not voided is not picked. */
export function leavesSomething(picked: readonly PickedQty[], lines: readonly Pick<TillTabLine, "id" | "qty" | "status">[]): boolean {
  const taken = new Map(picked.map((entry) => [entry.lineId, entry.qty] as const));
  return lines.some((line) => line.status !== "void" && line.qty - (taken.get(line.id) ?? 0) > 0);
}

/** rst-t1 (posmic): where a sent line stands at the kitchen, as the till says it: in the kitchen, ready at the pass, or served. */
export type LineStage = "inKitchen" | "ready" | "served";

/** A sent line's stage from its kitchen status; null for a line not sent (or voided, or sold). */
export function lineStageOf(line: Pick<TillTabLine, "status" | "kitchen">): LineStage | null {
  if (line.status !== "sent") return null;
  if (line.kitchen?.status === "served") return "served";
  if (line.kitchen?.status === "ready") return "ready";
  return "inKitchen";
}

/** The review's rows by row id with their stage: only lines the kitchen has. */
export function stageRows(tab: Pick<TillTab, "lines">): Record<string, LineStage> {
  const rows: Record<string, LineStage> = {};
  for (const line of liveLines(tab)) {
    const stage = lineStageOf(line);
    if (stage) rows[tabCartRowId(line.id)] = stage;
  }
  return rows;
}

/** A line's options and note, as one caption ("Large, no onions · for the child"). */
export function lineDetail(line: Pick<TillTabLine, "modifiers" | "note">): string {
  return [line.modifiers.map((modifier) => modifier.name).join(", "), line.note ?? ""].filter(Boolean).join(" · ");
}

/** The intents a link names that only the counter can open (its dialogs and its cart). */
const COUNTER_INTENTS: ReadonlySet<PosIntent["open"]> = new Set(["close", "held", "sales", "quotation", "kiosk"]);

/**
 * The screen the till opens on (ui-spec O3, S3, S4): the retail till without tables; with them, a link to a tab or a table
 * opens the Tables screen, a link to one of the counter's own dialogs (held sales, the drawer's close, a quotation) opens the
 * counter, and otherwise Settings → Restaurant says. Offline there are no tables (D7): the counter.
 */
export function tillModeAtStart(input: { restaurant: POSRestaurantSettings | undefined; offline: boolean; intent: PosIntent | null }): TillMode {
  if (!input.restaurant?.tables || input.offline) return "counter";
  if (input.intent?.open === "tab" || input.intent?.open === "table") return "tables";
  if (input.intent && COUNTER_INTENTS.has(input.intent.open)) return "counter";
  return input.restaurant.tillStart;
}

/** Minutes since the order was opened, for "Seated 12 min". */
export function minutesSeated(openedAt: string, now: number): number {
  const at = Date.parse(openedAt);
  return Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / 60_000)) : 0;
}

/** Each open order's lines ready at the pass, as last read: what "food ready" is measured against. */
export function readyByTab(tabs: readonly Pick<TabSummary, "id" | "kitchen">[]): Map<string, number> {
  return new Map(tabs.map((tab) => [tab.id, tab.kitchen.readyLines] as const));
}

/** The orders with more lines ready at the pass than at the last read; none at the first read (`seen` null: it only learns). */
export function newlyReady<T extends Pick<TabSummary, "id" | "kitchen">>(seen: ReadonlyMap<string, number> | null, tabs: readonly T[]): T[] {
  if (!seen) return [];
  return tabs.filter((tab) => tab.kitchen.readyLines > (seen.get(tab.id) ?? 0));
}

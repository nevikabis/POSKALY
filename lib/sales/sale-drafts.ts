import "server-only";

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { ApiError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { saleDraftLines, saleDrafts, type ActorKind, type FulfillmentKind, type SaleDraftLineStatus, type SaleDraftStatus, type SaleLineModifierJson } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import type { PosOperator } from "@/lib/pos/operator";
import { assertRestaurantOn } from "@/lib/restaurant/restaurant-switch";
import { assertTabPayable, tabBillStale } from "@/lib/restaurant/tab-store";
import { COMBO_PRICE_SOURCE } from "@/lib/restaurant/tab-combos";
import type { CreateSaleLineInput } from "@/lib/sales/create-sale";

/**
 * Orders before a sale (Posmic's sale drafts, reserved seam 4): an order header with line rows, completed by one sale
 * (`sales.draft_id`, unique: one sale per draft). In v1.1 the only drafts are restaurant tabs, written by the tab
 * services (lib/restaurant) and paid at the till through `createSale({ draftId })` (lib/sales/create-sale.ts):
 *
 * - **Versioned.** Every change bumps `version`; a payment that names a stale version is refused with 409, so a tab
 *   another till changed between the read and the payment is not sold from stale lines.
 * - **Priced once.** A line keeps the unit price it was taken at, its options' changes in (`unit_price`); the sale that
 *   pays the tab sells each line at it (`draftCartOf`), as a quotation's price is sold, so the bill is the tab's.
 * - **Completed once.** The sale claims the draft (still open, at its branch, at the version read) first in its own
 *   transaction (`completeDraftForSale`); a second sale of the same draft waits on that row and is refused, and the
 *   unique index on `sales.draft_id` holds it whatever writes.
 * - **Charged as shown.** The payment says what the bill it showed came to; a sale that now comes to another sum is
 *   refused with 409 before anything is taken (`assertDraftCharged`), and whose sale it is follows one rule for the bill
 *   and the sale (`draftSaleCustomerId`).
 *
 * Not ported (no such orders in this app yet): Posmic's generic order routes, parked sales, online orders, expiry and
 * stock holds (this app keeps no reservations: a tab's stock leaves when its sale is written).
 */

/** A restaurant tab is a draft of this source (lib/restaurant/tab-store.ts `TAB_SOURCE`). */
export const RESTAURANT_DRAFT_SOURCE = "restaurant";

export interface SaleDraftLineRecord {
  _id: string;
  position: number;
  productId: string;
  variantId: string | null;
  name: string;
  qty: number;
  unitPrice: number;
  modifiers: Array<Record<string, unknown>>;
  extensions: Record<string, unknown>;
  status: SaleDraftLineStatus;
  note: string | null;
}

export interface SaleDraftRecord {
  _id: string;
  source: string;
  customerId: string | null;
  fulfillmentKind: FulfillmentKind;
  status: SaleDraftStatus;
  locationId: string;
  registerId: string | null;
  version: number;
  notes: string | null;
  actorKind: ActorKind | null;
  actorId: string | null;
  lines: SaleDraftLineRecord[];
  createdAt: Date;
  updatedAt: Date;
}

type DraftRow = typeof saleDrafts.$inferSelect;
type DraftLineRow = typeof saleDraftLines.$inferSelect;

function recordOf(row: DraftRow, lines: readonly DraftLineRow[]): SaleDraftRecord {
  return {
    _id: row._id,
    source: row.source,
    customerId: row.customerId ?? null,
    fulfillmentKind: row.fulfillmentKind,
    status: row.status,
    locationId: row.locationId,
    registerId: row.registerId ?? null,
    version: row.version,
    notes: row.notes ?? null,
    actorKind: row.actorKind ?? null,
    actorId: row.actorId ?? null,
    lines: [...lines]
      .sort((a, b) => a.position - b.position)
      .map((line) => ({
        _id: line._id,
        position: line.position,
        productId: line.productId,
        variantId: line.variantId ?? null,
        name: typeof line.extensions.name === "string" ? line.extensions.name : "",
        qty: line.qty,
        unitPrice: line.unitPrice,
        modifiers: line.modifiers,
        extensions: line.extensions,
        status: line.status,
        note: line.note ?? null,
      })),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function readSaleDraft(id: string, executor: Executor = db): Promise<SaleDraftRecord | null> {
  if (!isValidId(id)) return null;
  const draftId = id.toLowerCase();
  const [row] = await executor.select().from(saleDrafts).where(eq(saleDrafts._id, draftId)).limit(1);
  if (!row) return null;
  const lines = await executor.select().from(saleDraftLines).where(eq(saleDraftLines.draftId, draftId)).orderBy(asc(saleDraftLines.position));
  return recordOf(row, lines);
}

export async function requireSaleDraft(id: string, executor: Executor = db): Promise<SaleDraftRecord> {
  const draft = await readSaleDraft(id, executor);
  if (!draft) throw new NotFoundError("Order");
  return draft;
}

/**
 * The draft a sale at `locationId` completes, read before the sale is priced: still open, at that branch, and (a
 * restaurant tab) while the restaurant is switched on, paid by someone who takes tables' orders, at the register that
 * owns the tab, with every item sent to the kitchen (lib/restaurant/tab-store.ts `assertTabPayable`). The claim in the
 * sale's transaction holds the version read here, so whatever changed since refuses the sale. A draft of any other
 * source has no payment rules yet, so it is refused (409 DRAFT_SOURCE_UNPAYABLE), never paid unchecked.
 */
export async function draftForSale(draftId: string, place: { locationId: string; operator: PosOperator; registerId: string | null }): Promise<SaleDraftRecord> {
  const draft = await requireSaleDraft(draftId);
  if (draft.locationId !== place.locationId) throw new ValidationError({ draftId: ["The order belongs to another branch"] });
  if (draft.status !== "open") throw new ConflictError(`This order is already ${draft.status}`, { status: draft.status });
  if (draft.source !== RESTAURANT_DRAFT_SOURCE) throw new ApiError("This order cannot be paid at the till", 409, "DRAFT_SOURCE_UNPAYABLE");
  await assertRestaurantOn();
  await assertTabPayable(draft, { operator: place.operator, registerId: place.registerId });
  return draft;
}

/** A cart line as the till sends it, enough to match it with the draft's. */
export interface DraftCartLineAsked {
  productId: string;
  variantId?: string | null;
  qty: number;
}

/** What a sale completing a draft sells: one cart line per draft line, each at its price as taken, and the facts its sale line keeps. */
export interface DraftCart {
  lines: CreateSaleLineInput[];
  /** Cart index → the unit price as taken: it takes the catalogue price's place, as a quotation's does (no override). */
  quotedPrices: Map<number, number>;
  /** Cart index → the draft line it sells and the options it was taken with. */
  facts: Array<{ draftLineId: string; modifiers: SaleLineModifierJson[] }>;
  /** The draft's customer: the sale's when the till names none, so their points and group prices follow the tab. */
  customerId: string | null;
}

const round6 = (value: number) => Math.round(value * 1e6) / 1e6;
const lineKey = (line: DraftCartLineAsked) => `${String(line.productId ?? "").trim().toLowerCase()}:${line.variantId ? String(line.variantId).trim().toLowerCase() : ""}:${round6(Number(line.qty))}`;

/** The options a draft line holds, as its sale line keeps them; an entry that does not read is left out. */
function modifiersOf(line: Pick<SaleDraftLineRecord, "modifiers">): SaleLineModifierJson[] {
  return line.modifiers.flatMap((value): SaleLineModifierJson[] => {
    const entry = value as Record<string, unknown> | null;
    if (!entry || typeof entry.optionId !== "string" || typeof entry.name !== "string") return [];
    const priceDelta = Number(entry.priceDelta);
    return [
      {
        optionId: entry.optionId,
        groupId: typeof entry.groupId === "string" ? entry.groupId : "",
        group: typeof entry.group === "string" ? entry.group : "",
        name: entry.name,
        priceDelta: Number.isFinite(priceDelta) ? priceDelta : 0,
      },
    ];
  });
}

/**
 * The cart a sale completing `draft` sells: its lines not voided and not yet sold, in order, each at its unit price as
 * taken. A combo line names its taken price as the combo's own (`price`): this app sells a combo as it stands at the sale
 * (lib/sales/combo-lines.ts), which refuses the sale when that is no longer the price the tab took.
 *
 * The till may send its cart too (`asked`): it must hold the same items in the same quantities, else the tab changed
 * since the till read it (409). The draft's lines are what is sold, never the request's.
 */
export function draftCartOf(draft: Pick<SaleDraftRecord, "lines" | "version" | "customerId">, asked: readonly DraftCartLineAsked[] = []): DraftCart {
  const live = draft.lines.filter((line) => line.status === "open" || line.status === "sent");
  if (live.length === 0) throw new ValidationError("This order has no items to pay");
  if (asked.length > 0) {
    const want = live.map(lineKey).sort();
    const got = asked.map(lineKey).sort();
    if (want.length !== got.length || want.some((key, index) => key !== got[index])) {
      throw new ConflictError("This order changed meanwhile: load it again", { version: draft.version });
    }
  }
  const quotedPrices = new Map<number, number>();
  const lines = live.map((line, index): CreateSaleLineInput => {
    const combo = line.extensions.priceSource === COMBO_PRICE_SOURCE;
    if (!combo) quotedPrices.set(index, line.unitPrice);
    return {
      productId: line.productId,
      variantId: line.variantId,
      qty: line.qty,
      ...(combo ? { price: line.unitPrice } : {}),
      ...(line.note ? { note: line.note } : {}),
    };
  });
  return { lines, quotedPrices, facts: live.map((line) => ({ draftLineId: line._id, modifiers: modifiersOf(line) })), customerId: draft.customerId };
}

/**
 * Whose sale completes an order: the customer the till names; none yet when it names a new one at the counter (they are
 * found or made with the sale, so the order's own customer is dropped); else the order's own, so their points and group
 * prices follow the tab. One rule for the sale and for the bill shown before it (lib/restaurant/tab-bill.ts).
 */
export function draftSaleCustomerId(asked: { customerId?: string | null; customer?: { name?: string | null } | null }, draftCustomerId: string | null): string | null {
  return asked.customerId || (asked.customer?.name?.trim() ? null : draftCustomerId);
}

/**
 * Charged as shown: the sale of a draft says what its bill came to (`shown`, before cash rounding), and a sale that now
 * comes to another sum (an offer ended since, the sale is for another customer than the bill was) is refused (409
 * TAB_BILL_STALE) before a number, a PIN or a tender is asked for. A caller that names no sum is held to none.
 */
export function assertDraftCharged(shown: number | null, total: number, currency: string): void {
  if (shown === null) return;
  const charged = quantizeToCurrency(total, currency);
  if (quantizeToCurrency(shown, currency) !== charged) throw tabBillStale(charged);
}

/**
 * Inside `createSale`'s transaction, before anything else is written: the draft the sale completes is claimed (still
 * open, at this branch, at the version the caller read when it names one) and its open lines fulfilled (a restaurant
 * tab's sent lines are the restaurant's sale hook's). A draft already completed, cancelled or expired, or changed since
 * it was read, refuses the sale with 409; a second sale of the same draft waits on this row and is refused so.
 */
export async function completeDraftForSale(tx: Tx, params: { draftId: string; locationId: string; now: Date; version?: number | null }): Promise<void> {
  const [claimed] = await tx
    .update(saleDrafts)
    .set({ status: "completed", version: sql`${saleDrafts.version} + 1`, updatedAt: params.now })
    .where(
      and(
        eq(saleDrafts._id, params.draftId),
        eq(saleDrafts.status, "open"),
        eq(saleDrafts.locationId, params.locationId),
        ...(params.version !== undefined && params.version !== null ? [eq(saleDrafts.version, params.version)] : []),
      ),
    )
    .returning({ id: saleDrafts._id });
  if (!claimed) {
    const [current] = await tx.select({ status: saleDrafts.status, locationId: saleDrafts.locationId, version: saleDrafts.version }).from(saleDrafts).where(eq(saleDrafts._id, params.draftId)).limit(1);
    if (!current) throw new NotFoundError("Order");
    if (current.locationId !== params.locationId) throw new ValidationError({ draftId: ["The order belongs to another branch"] });
    if (current.status === "open") throw new ConflictError("This order changed meanwhile: load it again", { version: current.version });
    throw new ConflictError(`This order is already ${current.status}`, { status: current.status });
  }
  await tx.update(saleDraftLines).set({ status: "fulfilled", updatedAt: params.now }).where(and(eq(saleDraftLines.draftId, params.draftId), inArray(saleDraftLines.status, ["open"])));
}

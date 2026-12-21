import { and, asc, desc, eq, gt, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import {
  customers,
  hotelBillCorrections,
  hotelDeposits,
  hotelFolioLines,
  hotelFolios,
  hotelMoneyEvents,
  hotelReservationRooms,
  hotelReservations,
  hotelRoomNights,
  hotelRooms,
  type HotelDepositStatus,
  type HotelFolioEntry,
  type HotelFolioKind,
  type HotelFolioLineKind,
  type HotelFolioRow,
  type HotelFolioStatus,
  type HotelMoneyEventKind,
  type HotelReservationRow,
  type HotelReservationStatus,
} from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation, type LocationScope } from "../../access/scope";
import { ConflictError, NotFoundError, uniqueViolationConstraint, ValidationError } from "../../api/errors";
import { likeContains } from "../../api/validate";
import { audit } from "../../audit";
import { newId } from "../../ids";
import { nextDocumentNumber, prepareDocumentNumber } from "../../numbering";
import { actorIdOf, FRONT_DESK_KEYS, FRONT_DESK_READERS, requireDesk, type HotelActor } from "../front-desk/front-desk-access";
import { clean, idOrNotFound, isId, requireBranch, round4, textOrNull, wholeIn, type HotelViewer } from "../hotel-access";
import { folioTotals, openLines, type FolioMoney, type FolioTotals } from "./folio-rules";

/**
 * BT H2 Hotel (D-784): folios, their lines and their reads.
 *
 * - **Kinds.** A booking's `guest` folio is opened at check-in (one per booking: `hotel_folios_guest_key`); a `room` folio for
 *   one room of it when the guest asks (one per room), a `group` folio for a group booking (one per booking) that pays its
 *   rooms' nights, a `company` folio for a company's account (a customer; any booking's lines may be moved to it). Each is
 *   numbered inside its transaction (`HF-000001`) and never deleted.
 * - **Where a charge goes.** A room night: the booking's group folio when there is one, else its room's folio, else the guest
 *   folio; anything else: the room's folio, else the guest folio (the desk may name another). Only an open folio takes it: when
 *   the guest folio was paid and closed before the stay ended, the room's own folio is opened for what comes after (POS-148).
 * - **States.** `open` takes charges, reversals and moves; `billed` once its final sale exists (folio-billing.ts), then only a
 *   settlement; `closed` once settled. Every write locks the folio, checks the `version` it was read at (409 when stale) and
 *   bumps it.
 *
 * Reading: hotel.view and the front desk's keys; writing: hotel.folio. Another branch's folio is 404.
 */

const NUMBER_KIND = "hotel-folio";
const NUMBER_PREFIX = "HF-";
export const FOLIO_NUMBER = { kind: NUMBER_KIND, prefix: NUMBER_PREFIX, seedFrom: { column: hotelFolios.number } } as const;

/** Seeds the folio counter before a transaction that may open a folio. */
export const prepareFolioNumber = () => prepareDocumentNumber(FOLIO_NUMBER);

export interface FolioLineView {
  id: string;
  kind: HotelFolioLineKind;
  entry: HotelFolioEntry;
  description: string;
  night: string | null;
  quantity: number;
  unitPrice: number;
  amount: number;
  ofLineId: string | null;
  sourceSale: { id: string; number: string | null } | null;
  billedSaleId: string | null;
  reason: string | null;
  /** Still on the folio (no reversal or move-out names it). */
  open: boolean;
  postedAt: string;
}

export interface FolioMoneyView {
  id: string;
  kind: HotelMoneyEventKind;
  amount: number;
  method: string | null;
  reference: string | null;
  saleId: string | null;
  note: string | null;
  posted: boolean;
  at: string;
}

export interface FolioDepositView {
  id: string;
  amount: number;
  method: string;
  appliedAmount: number;
  keptAmount: number;
  refundedAmount: number;
  heldAmount: number;
  status: HotelDepositStatus;
  createdAt: string;
}

export interface FolioSummary {
  id: string;
  number: string;
  kind: HotelFolioKind;
  status: HotelFolioStatus;
  locationId: string;
  reservationId: string | null;
  reservationNumber: string | null;
  reservationRoomId: string | null;
  payer: { customerId: string | null; name: string };
  version: number;
  createdAt: string;
}

export interface FolioView extends FolioSummary {
  reservation: { id: string; number: string; status: HotelReservationStatus; arrival: string; departure: string; bookerName: string } | null;
  room: { id: string; number: string } | null;
  finalSale: { id: string; number: string | null; total: number } | null;
  billedAt: string | null;
  closedAt: string | null;
  note: string | null;
  lines: FolioLineView[];
  totals: FolioTotals;
  deposits: FolioDepositView[];
  money: FolioMoneyView[];
  /**
   * HC lane B (D-811, HC-34): the bill's corrections after it was made: credit notes (a return of the final sale or of a POS
   * sale charged to the room) and supplemental invoices, each with its original sale and its document.
   */
  corrections: Array<{ id: string; kind: "credit_note" | "supplemental"; originalSaleId: string; originalSaleNumber: string | null; documentId: string; documentNumber: string | null; amount: number; reason: string; at: string }>;
}

/** The viewer's branches as a condition (none for someone who sees every branch). Internal. */
export function inScope(scope: LocationScope, column: typeof hotelFolios.locationId | typeof hotelDeposits.locationId | typeof hotelReservations.locationId): SQL | undefined {
  if (scope.locationIds === null) return undefined;
  if (scope.locationIds.length === 0) return sql`false`;
  return inArray(column, scope.locationIds.map((id) => id.toLowerCase()));
}

export function summaryOfFolio(row: HotelFolioRow, reservationNumber: string | null): FolioSummary {
  return {
    id: row._id,
    number: row.number,
    kind: row.kind,
    status: row.status,
    locationId: row.locationId,
    reservationId: row.reservationId ?? null,
    reservationNumber,
    reservationRoomId: row.reservationRoomId ?? null,
    payer: { customerId: row.payerCustomerId ?? null, name: row.payerName },
    version: row.version,
    createdAt: row.createdAt.toISOString(),
  };
}

/** What money rows make of a folio, for its sums (pure: the rows may be read for many folios at once). Internal. */
export function folioMoneyFrom(
  row: Pick<HotelFolioRow, "finalSaleId" | "finalTotal">,
  events: ReadonlyArray<Pick<typeof hotelMoneyEvents.$inferSelect, "kind" | "amount">>,
  deposits: FolioMoney["deposits"],
): FolioMoney {
  return {
    finalSaleId: row.finalSaleId ?? null,
    finalTotal: row.finalTotal ?? null,
    // BT H4 (D-788): what the guest prepaid to an OTA pays the folio as a payment does (the OTA owes it: OTA receivable).
    payments: round4(events.filter((event) => event.kind === "folio_payment" || event.kind === "ota_prepaid").reduce((sum, event) => sum + event.amount, 0)),
    refunds: round4(events.filter((event) => event.kind === "folio_refund").reduce((sum, event) => sum + event.amount, 0)),
    deposits: deposits.map((deposit) => ({ amount: deposit.amount, refunded: deposit.refunded })),
  };
}

/** What the folio holds of money: payments, refunds, deposits (for the sums). Internal. */
export async function folioMoneyOf(executor: Executor, row: Pick<HotelFolioRow, "_id" | "finalSaleId" | "finalTotal">): Promise<FolioMoney> {
  const events = await executor
    .select({ kind: hotelMoneyEvents.kind, amount: hotelMoneyEvents.amount })
    .from(hotelMoneyEvents)
    .where(and(eq(hotelMoneyEvents.folioId, row._id), inArray(hotelMoneyEvents.kind, ["folio_payment", "folio_refund", "ota_prepaid"])));
  const deposits = await executor.select({ amount: hotelDeposits.amount, refunded: hotelDeposits.refundedAmount }).from(hotelDeposits).where(eq(hotelDeposits.folioId, row._id));
  return folioMoneyFrom(row, events, deposits);
}

/** A folio's lines, oldest first. Internal. */
export async function folioLinesOf(executor: Executor, folioId: string) {
  return executor.select().from(hotelFolioLines).where(eq(hotelFolioLines.folioId, folioId)).orderBy(asc(hotelFolioLines.createdAt), asc(hotelFolioLines._id));
}

/** A folio's sums from the database. Internal. */
export async function totalsOfFolio(executor: Executor, row: HotelFolioRow): Promise<FolioTotals> {
  return folioTotals(await folioLinesOf(executor, row._id), await folioMoneyOf(executor, row));
}

/** The folio locked for a write: the branch checked (404), its `version` when one is sent (409 when stale). Internal. */
export async function lockFolio(tx: Tx, id: string, viewer: HotelViewer, version?: number): Promise<HotelFolioRow> {
  const folioId = idOrNotFound(id, "Folio not found");
  if (version !== undefined && !wholeIn(version, 1, 2_000_000_000)) throw new ValidationError({ version: ["The folio's version"] });
  const [row] = await tx.select().from(hotelFolios).where(eq(hotelFolios._id, folioId)).limit(1).for("update");
  if (!row || !canAccessLocation(viewer.scope, row.locationId)) throw new NotFoundError("Folio not found");
  if (version !== undefined && version !== row.version) throw new ConflictError("This folio was changed meanwhile: open it again", { version: row.version });
  return row;
}

/** Refuses a folio that no longer takes charges. Internal. */
export function requireOpenFolio(row: HotelFolioRow): void {
  if (row.status === "open") return;
  throw new ConflictError(row.status === "billed" ? `Folio ${row.number} is billed (sale ${row.finalSaleNumber ?? ""}): settle it` : `Folio ${row.number} is closed`);
}

export async function bumpFolio(tx: Tx, row: HotelFolioRow, patch: Partial<typeof hotelFolios.$inferInsert> = {}): Promise<void> {
  await tx.update(hotelFolios).set({ ...patch, version: row.version + 1, updatedAt: new Date() }).where(eq(hotelFolios._id, row._id));
}

export interface FolioLineInsert {
  folioId: string;
  reservationId?: string | null;
  kind: HotelFolioLineKind;
  entry?: HotelFolioEntry;
  description: string;
  night?: string | null;
  quantity?: number;
  unitPrice: number;
  amount: number;
  ofLineId?: string | null;
  roomNightId?: string | null;
  sourceSaleId?: string | null;
  sourceSaleNumber?: string | null;
  billedSaleId?: string | null;
  reason?: string | null;
  postedBy?: string | null;
}

/** Appends one line (never edited after, but for the billing sale's id). Internal. */
export async function insertFolioLine(tx: Tx, line: FolioLineInsert): Promise<string> {
  const id = newId();
  await tx.insert(hotelFolioLines).values({
    _id: id,
    folioId: line.folioId,
    reservationId: line.reservationId ?? null,
    kind: line.kind,
    entry: line.entry ?? "charge",
    description: clean(line.description).slice(0, 200) || line.kind,
    night: line.night ?? null,
    quantity: line.quantity ?? 1,
    unitPrice: round4(line.unitPrice),
    amount: round4(line.amount),
    ofLineId: line.ofLineId ?? null,
    roomNightId: line.roomNightId ?? null,
    sourceSaleId: line.sourceSaleId ?? null,
    sourceSaleNumber: line.sourceSaleNumber ?? null,
    billedSaleId: line.billedSaleId ?? null,
    reason: textOrNull(line.reason)?.slice(0, 300) ?? null,
    postedBy: line.postedBy ?? null,
  });
  return id;
}

/** Bumps the version of a booking's open folios (charges were posted on them). Internal. */
export async function bumpOpenFoliosOf(tx: Tx, reservationId: string): Promise<void> {
  await tx.update(hotelFolios).set({ version: sql`${hotelFolios.version} + 1`, updatedAt: new Date() }).where(and(eq(hotelFolios.reservationId, reservationId), eq(hotelFolios.status, "open")));
}

/** The booking's guest folio, opened when it has none (inside the caller's transaction; the counter prepared). Internal. */
export async function guestFolioIn(tx: Tx, reservation: HotelReservationRow, actorId: string | null): Promise<HotelFolioRow> {
  const [found] = await tx.select().from(hotelFolios).where(and(eq(hotelFolios.reservationId, reservation._id), eq(hotelFolios.kind, "guest"))).limit(1);
  if (found) return found;
  const number = await nextDocumentNumber({ ...FOLIO_NUMBER, tx });
  const [made] = await tx
    .insert(hotelFolios)
    .values({
      number,
      kind: "guest",
      locationId: reservation.locationId,
      reservationId: reservation._id,
      payerCustomerId: reservation.bookerCustomerId ?? null,
      payerName: reservation.bookerName,
      createdBy: actorId,
    })
    .returning();
  return made!;
}

/** The booking's folios: guest first, then group, then the rooms'. Internal. */
export async function foliosOfReservation(executor: Executor, reservationId: string): Promise<HotelFolioRow[]> {
  const rows = await executor.select().from(hotelFolios).where(eq(hotelFolios.reservationId, reservationId)).orderBy(asc(hotelFolios.createdAt));
  const order: Record<HotelFolioKind, number> = { guest: 0, group: 1, room: 2, company: 3 };
  return rows.sort((a, b) => order[a.kind] - order[b.kind]);
}

/**
 * The open folio a charge of a booking goes to (see the module comment): a room night to the group folio, else the room's,
 * else the guest folio; anything else to the room's, else the guest folio. The guest folio is opened when missing. Internal.
 */
export async function chargeFolioFor(tx: Tx, reservation: HotelReservationRow, reservationRoomId: string | null, kind: HotelFolioLineKind, actorId: string | null): Promise<HotelFolioRow> {
  const folios = await foliosOfReservation(tx, reservation._id);
  const usable = (row: HotelFolioRow | undefined) => (row && row.status === "open" ? row : undefined);
  const group = kind === "room_night" ? usable(folios.find((row) => row.kind === "group")) : undefined;
  const room = reservationRoomId ? usable(folios.find((row) => row.kind === "room" && row.reservationRoomId === reservationRoomId)) : undefined;
  const target = group ?? room ?? usable(folios.find((row) => row.kind === "guest"));
  if (target) return target;
  const guest = folios.find((row) => row.kind === "guest");
  if (!guest) return guestFolioIn(tx, reservation, actorId);
  // POS-148: the guest folio was closed early. The room's own folio takes what the stay still costs, for the same payer.
  if (!reservationRoomId || folios.some((row) => row.kind === "room" && row.reservationRoomId === reservationRoomId)) {
    throw new ConflictError(`Every bill of booking ${reservation.number} is closed, so nothing more can be charged to it`);
  }
  const number = await nextDocumentNumber({ ...FOLIO_NUMBER, tx });
  const [made] = await tx
    .insert(hotelFolios)
    .values({ number, kind: "room", locationId: reservation.locationId, reservationId: reservation._id, reservationRoomId, payerCustomerId: guest.payerCustomerId, payerName: guest.payerName, note: `After ${guest.number}`, createdBy: actorId })
    .returning();
  return made!;
}

/**
 * The folio a booking's money and charges go to when none is named: the guest folio. Once that is closed (POS-148), the room's own
 * folio, but only when it can be no one else's: the guest is in the house, the booking has one room, and both folios have the same
 * payer. Anything else answers the guest folio, which then refuses as closed. Internal.
 */
export async function openBillOf(executor: Executor, reservation: Pick<HotelReservationRow, "_id" | "status">, folios: readonly HotelFolioRow[]): Promise<HotelFolioRow | undefined> {
  const guest = folios.find((row) => row.kind === "guest");
  if (!guest || guest.status === "open" || reservation.status !== "in_house") return guest;
  const lines = await executor.select({ id: hotelReservationRooms._id }).from(hotelReservationRooms).where(and(eq(hotelReservationRooms.reservationId, reservation._id), eq(hotelReservationRooms.status, "active")));
  const own = lines.length === 1 ? folios.find((row) => row.kind === "room" && row.reservationRoomId === lines[0]!.id && row.status === "open") : undefined;
  return own && own.payerCustomerId === guest.payerCustomerId && own.payerName === guest.payerName ? own : guest;
}

/** POS-148: refuses nights added to an in-house stay that no folio could take any more (`chargeFolioFor`). Internal. */
export async function requireFolioForNewNights(executor: Executor, reservationId: string, reservationRoomIds: readonly string[]): Promise<void> {
  const folios = await foliosOfReservation(executor, reservationId);
  if (!folios.some((row) => row.kind === "guest") || folios.some((row) => row.status === "open" && row.kind !== "room")) return;
  if (reservationRoomIds.some((id) => folios.some((row) => row.kind === "room" && row.reservationRoomId === id && row.status !== "open"))) {
    throw new ConflictError("Every bill of this stay is paid and closed, so it cannot take more nights: check the guest out and make a new booking for them");
  }
}

/** The room nights of a booking that cost money and are on no folio yet. Internal. */
export async function nightsNotOnFolio(executor: Executor, reservationId: string): Promise<Array<{ id: string; reservationRoomId: string; night: string }>> {
  return executor
    .select({ id: hotelRoomNights._id, reservationRoomId: hotelRoomNights.reservationRoomId, night: hotelRoomNights.night })
    .from(hotelRoomNights)
    .leftJoin(hotelFolioLines, and(eq(hotelFolioLines.roomNightId, hotelRoomNights._id), eq(hotelFolioLines.entry, "charge"), eq(hotelFolioLines.kind, "room_night")))
    .where(and(eq(hotelRoomNights.reservationId, reservationId), eq(hotelRoomNights.status, "active"), gt(hotelRoomNights.amount, 0), isNull(hotelFolioLines._id)));
}

/**
 * POS-148: refuses the final bill of an in-house stay's folio when a room night not on a folio yet would have no folio left to go
 * to (`chargeFolioFor`): the guest could not be checked out. Internal.
 */
export async function requireFolioForNights(executor: Executor, folio: HotelFolioRow): Promise<void> {
  if (!folio.reservationId || folio.status !== "open") return;
  const [reservation] = await executor.select({ status: hotelReservations.status }).from(hotelReservations).where(eq(hotelReservations._id, folio.reservationId)).limit(1);
  if (reservation?.status !== "in_house") return;
  const others = (await foliosOfReservation(executor, folio.reservationId)).filter((row) => row._id !== folio._id);
  if (others.some((row) => row.status === "open" && row.kind !== "room")) return;
  const closedRooms = new Set([...others.filter((row) => row.status !== "open"), folio].map((row) => row.reservationRoomId).filter(Boolean));
  if (!closedRooms.size) return;
  const stranded = (await nightsNotOnFolio(executor, folio.reservationId)).some((night) => closedRooms.has(night.reservationRoomId));
  if (stranded) throw new ConflictError("This is the stay's last bill and not every night is on it yet: take the money as a deposit, and close the bill at the check-out");
}

// ------------------------------------------------------------------ reads

function lineViews(rows: Awaited<ReturnType<typeof folioLinesOf>>): FolioLineView[] {
  const open = new Set(openLines(rows).map((row) => row._id));
  return rows.map((row) => ({
    id: row._id,
    kind: row.kind,
    entry: row.entry,
    description: row.description,
    night: row.night ?? null,
    quantity: row.quantity,
    unitPrice: row.unitPrice,
    amount: row.amount,
    ofLineId: row.ofLineId ?? null,
    sourceSale: row.sourceSaleId ? { id: row.sourceSaleId, number: row.sourceSaleNumber ?? null } : null,
    billedSaleId: row.billedSaleId ?? null,
    reason: row.reason ?? null,
    open: open.has(row._id),
    postedAt: row.createdAt.toISOString(),
  }));
}

const depositView = (row: typeof hotelDeposits.$inferSelect): FolioDepositView => ({
  id: row._id,
  amount: row.amount,
  method: row.method,
  appliedAmount: row.appliedAmount,
  keptAmount: row.keptAmount,
  refundedAmount: row.refundedAmount,
  heldAmount: round4(row.amount - row.appliedAmount - row.keptAmount - row.refundedAmount),
  status: row.status,
  createdAt: row.createdAt.toISOString(),
});

/** One folio, whole (no permission check: the callers made theirs). Internal. */
export async function folioViewOf(folioId: string, executor: Executor = db): Promise<FolioView | null> {
  const [row] = await executor.select().from(hotelFolios).where(eq(hotelFolios._id, folioId)).limit(1);
  if (!row) return null;
  const [reservation] = row.reservationId ? await executor.select().from(hotelReservations).where(eq(hotelReservations._id, row.reservationId)).limit(1) : [];
  let room: FolioView["room"] = null;
  if (row.reservationRoomId) {
    const [night] = await executor
      .select({ id: hotelRooms._id, number: hotelRooms.number })
      .from(hotelRoomNights)
      .innerJoin(hotelRooms, eq(hotelRooms._id, hotelRoomNights.roomId))
      .where(and(eq(hotelRoomNights.reservationRoomId, row.reservationRoomId), eq(hotelRoomNights.status, "active")))
      .orderBy(desc(hotelRoomNights.night))
      .limit(1);
    room = night ? { id: night.id, number: night.number } : null;
  }
  const lines = await folioLinesOf(executor, row._id);
  const money = await executor.select().from(hotelMoneyEvents).where(eq(hotelMoneyEvents.folioId, row._id)).orderBy(asc(hotelMoneyEvents.createdAt), asc(hotelMoneyEvents._id));
  const deposits = await executor.select().from(hotelDeposits).where(eq(hotelDeposits.folioId, row._id)).orderBy(asc(hotelDeposits.createdAt));
  const totals = folioTotals(lines, await folioMoneyOf(executor, row));
  const corrections = row.status === "open" ? [] : await executor.select().from(hotelBillCorrections).where(eq(hotelBillCorrections.folioId, row._id)).orderBy(asc(hotelBillCorrections.createdAt));
  return {
    ...summaryOfFolio(row, reservation?.number ?? null),
    reservation: reservation ? { id: reservation._id, number: reservation.number, status: reservation.status, arrival: reservation.arrival, departure: reservation.departure, bookerName: reservation.bookerName } : null,
    room,
    finalSale: row.finalSaleId ? { id: row.finalSaleId, number: row.finalSaleNumber ?? null, total: row.finalTotal ?? 0 } : null,
    billedAt: row.billedAt ? row.billedAt.toISOString() : null,
    closedAt: row.closedAt ? row.closedAt.toISOString() : null,
    note: row.note ?? null,
    lines: lineViews(lines),
    totals,
    deposits: deposits.map(depositView),
    money: money.map((event) => ({ id: event._id, kind: event.kind, amount: event.amount, method: event.method ?? null, reference: event.reference ?? null, saleId: event.saleId ?? null, note: event.note ?? null, posted: event.postedAt !== null, at: event.createdAt.toISOString() })),
    corrections: corrections.map((entry) => ({ id: entry._id, kind: entry.kind, originalSaleId: entry.originalSaleId, originalSaleNumber: entry.originalSaleNumber ?? null, documentId: entry.documentId, documentNumber: entry.documentNumber ?? null, amount: entry.amount, reason: entry.reason, at: entry.createdAt.toISOString() })),
  };
}

export async function readFolio(id: string, viewer: HotelViewer): Promise<FolioView> {
  requireDesk(viewer, FRONT_DESK_READERS);
  const view = await folioViewOf(idOrNotFound(id, "Folio not found"));
  if (!view || !canAccessLocation(viewer.scope, view.locationId)) throw new NotFoundError("Folio not found");
  return view;
}

export interface FolioQuery {
  locationId?: string;
  status?: HotelFolioStatus;
  kind?: HotelFolioKind;
  reservationId?: string;
  q?: string;
}

export interface FolioListRow extends FolioSummary {
  balance: number;
  charges: number;
}

/** Folios, newest first, at most 200 (open and billed ones unless a status is asked). */
export async function findFolios(query: FolioQuery, viewer: HotelViewer): Promise<FolioListRow[]> {
  requireDesk(viewer, FRONT_DESK_READERS);
  const conditions: SQL[] = [];
  const scope = inScope(viewer.scope, hotelFolios.locationId);
  if (scope) conditions.push(scope);
  if (query.locationId && isId(query.locationId)) conditions.push(eq(hotelFolios.locationId, query.locationId.toLowerCase()));
  if (query.status) conditions.push(eq(hotelFolios.status, query.status));
  else conditions.push(inArray(hotelFolios.status, ["open", "billed"]));
  if (query.kind) conditions.push(eq(hotelFolios.kind, query.kind));
  if (query.reservationId && isId(query.reservationId)) conditions.push(eq(hotelFolios.reservationId, query.reservationId.toLowerCase()));
  const q = clean(query.q);
  if (q) {
    const like = likeContains(q);
    conditions.push(or(ilike(hotelFolios.number, like), ilike(hotelFolios.payerName, like), ilike(hotelReservations.number, like))!);
  }
  const rows = await db
    .select({ folio: hotelFolios, reservationNumber: hotelReservations.number })
    .from(hotelFolios)
    .leftJoin(hotelReservations, eq(hotelReservations._id, hotelFolios.reservationId))
    .where(and(...conditions))
    .orderBy(desc(hotelFolios.createdAt))
    .limit(200);
  const out: FolioListRow[] = [];
  for (const { folio, reservationNumber } of rows) {
    const totals = await totalsOfFolio(db, folio);
    out.push({ ...summaryOfFolio(folio, reservationNumber ?? null), balance: totals.balance, charges: totals.charges });
  }
  return out;
}

// ------------------------------------------------------------------ open a folio

export interface OpenFolioInput {
  kind: "room" | "group" | "company";
  reservationId?: string | null;
  reservationRoomId?: string | null;
  /** A company folio's company (a customer); a room or group folio's payer when not the booker. */
  payerCustomerId?: string | null;
  payerName?: string | null;
  /** A company folio's branch. */
  locationId?: string | null;
  note?: string | null;
}

/** Opens a room, group or company folio (a guest folio is opened at check-in). */
export async function openFolio(input: OpenFolioInput, actor: HotelActor): Promise<FolioView> {
  const viewer = actor.viewer;
  requireDesk(viewer, FRONT_DESK_KEYS.folio);
  const problems: Record<string, string[]> = {};
  const add = (field: string, message: string) => (problems[field] ??= []).push(message);
  if (!["room", "group", "company"].includes(input.kind)) add("kind", "A room, group or company folio");
  if (input.kind !== "company" && !isId(input.reservationId)) add("reservationId", "Pick the booking");
  if (input.kind === "room" && !isId(input.reservationRoomId)) add("reservationRoomId", "Pick the room of the booking");
  if (input.kind === "company" && !isId(input.payerCustomerId)) add("payerCustomerId", "Pick the company (a customer)");
  if (input.kind === "company" && !isId(input.locationId)) add("locationId", "Pick the branch");
  if (input.payerCustomerId !== undefined && input.payerCustomerId !== null && !isId(input.payerCustomerId)) add("payerCustomerId", "Pick the customer");
  if (clean(input.payerName).length > 160) add("payerName", "At most 160 characters");
  if (clean(input.note).length > 500) add("note", "At most 500 characters");
  if (Object.keys(problems).length) throw new ValidationError(problems);
  const payerCustomerId = input.payerCustomerId ? input.payerCustomerId.toLowerCase() : null;
  let payerName = textOrNull(input.payerName);
  if (payerCustomerId) {
    const [customer] = await db.select({ name: customers.name }).from(customers).where(eq(customers._id, payerCustomerId)).limit(1);
    if (!customer) throw new ValidationError({ payerCustomerId: ["Customer not found"] });
    payerName ??= customer.name;
  }
  await prepareFolioNumber();
  try {
    const folioId = await withTransaction("hotel.folio.open", async (tx) => {
      let values: typeof hotelFolios.$inferInsert;
      if (input.kind === "company") {
        const locationId = input.locationId!.toLowerCase();
        requireBranch(viewer, locationId);
        values = { number: "", kind: "company", locationId, payerCustomerId, payerName: payerName!, note: textOrNull(input.note) };
      } else {
        const [reservation] = await tx.select().from(hotelReservations).where(eq(hotelReservations._id, input.reservationId!.toLowerCase())).limit(1);
        if (!reservation || !canAccessLocation(viewer.scope, reservation.locationId)) throw new NotFoundError("Booking not found");
        if (!["confirmed", "in_house"].includes(reservation.status)) throw new ConflictError("Open a folio for a confirmed or in-house booking");
        let reservationRoomId: string | null = null;
        if (input.kind === "room") {
          const [line] = await tx.select().from(hotelReservationRooms).where(and(eq(hotelReservationRooms._id, input.reservationRoomId!.toLowerCase()), eq(hotelReservationRooms.reservationId, reservation._id))).limit(1);
          if (!line || line.status !== "active") throw new ValidationError({ reservationRoomId: ["Not a room of this booking"] });
          reservationRoomId = line._id;
        } else if (reservation.roomCount < 2) {
          throw new ValidationError({ kind: ["A group folio is for a booking of two rooms or more"] });
        }
        values = {
          number: "",
          kind: input.kind,
          locationId: reservation.locationId,
          reservationId: reservation._id,
          reservationRoomId,
          payerCustomerId: payerCustomerId ?? reservation.bookerCustomerId ?? null,
          payerName: payerName ?? reservation.bookerName,
          note: textOrNull(input.note),
        };
      }
      const number = await nextDocumentNumber({ ...FOLIO_NUMBER, tx });
      const [made] = await tx.insert(hotelFolios).values({ ...values, number, createdBy: actorIdOf(viewer) }).returning({ id: hotelFolios._id });
      await audit(actor.audit, { action: "CREATE", resource: "hotelFolio", resourceId: made!.id, resourceName: number, changes: { after: { kind: values.kind, payerName: values.payerName } } }, { tx });
      return made!.id;
    });
    return readFolio(folioId, viewer);
  } catch (error) {
    const key = uniqueViolationConstraint(error);
    if (key === "hotel_folios_room_key") throw new ConflictError("This room already has its own folio");
    if (key === "hotel_folios_group_key") throw new ConflictError("This booking already has a group folio");
    throw error;
  }
}

/** The number of folios a booking has, by status (the front desk's board). Internal. */
export async function folioCountsOf(reservationIds: readonly string[]): Promise<Map<string, { open: number; billed: number; closed: number }>> {
  const out = new Map<string, { open: number; billed: number; closed: number }>();
  if (!reservationIds.length) return out;
  const rows = await db
    .select({ reservationId: hotelFolios.reservationId, status: hotelFolios.status, count: sql<number>`count(*)::int` })
    .from(hotelFolios)
    .where(inArray(hotelFolios.reservationId, [...reservationIds]))
    .groupBy(hotelFolios.reservationId, hotelFolios.status);
  for (const row of rows) {
    if (!row.reservationId) continue;
    const entry = out.get(row.reservationId) ?? { open: 0, billed: 0, closed: 0 };
    entry[row.status] += row.count;
    out.set(row.reservationId, entry);
  }
  return out;
}

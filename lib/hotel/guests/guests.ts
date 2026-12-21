import { and, asc, desc, eq, ilike, inArray, isNotNull, ne, or } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, hotelGuests, hotelReservationGuests, hotelReservationRooms, hotelReservations, type HotelGender, type HotelGuestRow, type HotelIdKind, type HotelReservationStatus } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { ConflictError, isUniqueViolation, NotFoundError, ValidationError } from "../../api/errors";
import { likeContains } from "../../api/validate";
import { audit, type AuditContext } from "../../audit";
import { newId } from "../../ids";
import { readPartyDefaults } from "../../parties/party-settings";
import { clean, failIf, HOTEL_KEYS, HOTEL_READERS, idOrNotFound, isDay, isId, mayHotel, problemsBag, requireHotel, round4, textOrNull, type HotelViewer } from "../hotel-access";
import { documentKeysOf, duplicateGroups, duplicateKeyOf, issuingCountryOf } from "./guest-documents";
import { movePapersIn } from "./guest-papers";

/**
 * BT H1 Hotel (D-781): the guest register (`hotel_guests`): who stays, apart from who books (a booking's booker is a
 * customer or a typed name; its staying guests are rows here, `hotel_reservation_guests`). Name, phone, email, gender, date
 * of birth, nationality, the identity document (NID, passport, birth certificate, driving licence: number, issuing
 * country, expiry, image), photo, address, company, VIP with a note. One active guest per document (kind + country +
 * number, any case); a guest may be a customer record too.
 *
 * Identity numbers and ID images are seen and written only with `hotel.guest_ids`; without it they come back masked
 * ("••••3456") and a change to them is refused. `hotel.reserve` registers and edits guests; whoever reads the hotel reads.
 * The stay history lists the bookings the guest stayed in (and those their customer record booked), newest first.
 */

export const ID_KINDS: readonly HotelIdKind[] = ["nid", "passport", "birth_certificate", "driving_licence", "other"];
export const GENDERS: readonly HotelGender[] = ["male", "female", "other"];

export interface GuestInput {
  customerId?: string | null;
  fullName: string;
  phone?: string | null;
  email?: string | null;
  gender?: HotelGender | null;
  dateOfBirth?: string | null;
  nationality?: string | null;
  idKind?: HotelIdKind | null;
  idNumber?: string | null;
  idCountry?: string | null;
  idExpiry?: string | null;
  photoUrl?: string | null;
  idImageUrl?: string | null;
  address?: string | null;
  company?: string | null;
  vip?: boolean;
  vipNote?: string | null;
  note?: string | null;
}

export interface GuestView {
  id: string;
  customer: { id: string; name: string } | null;
  fullName: string;
  phone: string | null;
  email: string | null;
  gender: HotelGender | null;
  dateOfBirth: string | null;
  nationality: string | null;
  idKind: HotelIdKind | null;
  /** Masked ("••••3456") without `hotel.guest_ids`. */
  idNumber: string | null;
  idMasked: boolean;
  idCountry: string | null;
  idExpiry: string | null;
  photoUrl: string | null;
  /** Null without `hotel.guest_ids`. */
  idImageUrl: string | null;
  address: string | null;
  company: string | null;
  vip: boolean;
  vipNote: string | null;
  note: string | null;
  status: "active" | "archived";
  updatedAt: string;
}

export interface GuestStay {
  reservationId: string;
  number: string;
  locationId: string;
  arrival: string;
  departure: string;
  nights: number;
  status: HotelReservationStatus;
  /** `stayed`: a staying guest of the booking; `booked`: their customer record booked it. */
  role: "stayed" | "booked";
  roomTotal: number;
}

export interface GuestDetail {
  guest: GuestView;
  stays: GuestStay[];
  /** Over the stays not cancelled: how many, the nights, the room total, the last departure. */
  summary: { stays: number; nights: number; roomTotal: number; lastDeparture: string | null };
}

export function maskId(value: string | null): string | null {
  if (!value) return null;
  return value.length <= 4 ? "••••" : `••••${value.slice(-4)}`;
}

export function guestView(row: HotelGuestRow, customerName: string | null, viewer: Pick<HotelViewer, "permissions">): GuestView {
  const seesIds = mayHotel(viewer, HOTEL_KEYS.guestIds);
  return {
    id: row._id,
    customer: row.customerId ? { id: row.customerId, name: customerName ?? "" } : null,
    fullName: row.fullName,
    phone: row.phone ?? null,
    email: row.email ?? null,
    gender: row.gender ?? null,
    dateOfBirth: row.dateOfBirth ?? null,
    nationality: row.nationality ?? null,
    idKind: row.idKind ?? null,
    idNumber: seesIds ? (row.idNumber ?? null) : maskId(row.idNumber ?? null),
    idMasked: !seesIds && Boolean(row.idNumber),
    idCountry: row.idCountry ?? null,
    idExpiry: row.idExpiry ?? null,
    photoUrl: row.photoUrl ?? null,
    idImageUrl: seesIds ? (row.idImageUrl ?? null) : null,
    address: row.address ?? null,
    company: row.company ?? null,
    vip: row.vip,
    vipNote: row.vipNote ?? null,
    note: row.note ?? null,
    status: row.status,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function findGuests(query: { q?: string; vip?: boolean; status?: "active" | "archived" }, viewer: HotelViewer): Promise<GuestView[]> {
  requireHotel(viewer, HOTEL_READERS);
  const conditions = [eq(hotelGuests.status, query.status ?? "active")];
  if (query.vip) conditions.push(eq(hotelGuests.vip, true));
  const q = clean(query.q);
  if (q) {
    const like = likeContains(q);
    const byDocument = mayHotel(viewer, HOTEL_KEYS.guestIds) ? [ilike(hotelGuests.idNumber, like)] : [];
    conditions.push(or(ilike(hotelGuests.fullName, like), ilike(hotelGuests.phone, like), ilike(hotelGuests.email, like), ...byDocument)!);
  }
  const rows = await db
    .select({ guest: hotelGuests, customerName: customers.name })
    .from(hotelGuests)
    .leftJoin(customers, eq(customers._id, hotelGuests.customerId))
    .where(and(...conditions))
    .orderBy(desc(hotelGuests.vip), asc(hotelGuests.fullName))
    .limit(100);
  return rows.map((row) => guestView(row.guest, row.customerName ?? null, viewer));
}

export async function readGuest(id: string, viewer: HotelViewer): Promise<GuestDetail> {
  requireHotel(viewer, HOTEL_READERS);
  const guestId = idOrNotFound(id, "Guest not found");
  const [row] = await db.select({ guest: hotelGuests, customerName: customers.name }).from(hotelGuests).leftJoin(customers, eq(customers._id, hotelGuests.customerId)).where(eq(hotelGuests._id, guestId)).limit(1);
  if (!row) throw new NotFoundError("Guest not found");
  const stayedIn = await db.select({ reservationId: hotelReservationGuests.reservationId }).from(hotelReservationGuests).where(and(eq(hotelReservationGuests.guestId, guestId), eq(hotelReservationGuests.status, "active")));
  const stayedIds = new Set(stayedIn.map((entry) => entry.reservationId));
  const conditions = [];
  if (stayedIds.size) conditions.push(inArray(hotelReservations._id, [...stayedIds]));
  if (row.guest.customerId) conditions.push(eq(hotelReservations.bookerCustomerId, row.guest.customerId));
  const reservations = conditions.length
    ? await db
        .select()
        .from(hotelReservations)
        .where(or(...conditions))
        .orderBy(desc(hotelReservations.arrival))
        .limit(200)
    : [];
  const stays: GuestStay[] = reservations
    .filter((reservation) => viewer.scope.locationIds === null || viewer.scope.locationIds.includes(reservation.locationId))
    .map((reservation) => ({
      reservationId: reservation._id,
      number: reservation.number,
      locationId: reservation.locationId,
      arrival: reservation.arrival,
      departure: reservation.departure,
      nights: reservation.nights,
      status: reservation.status as HotelReservationStatus,
      role: stayedIds.has(reservation._id) ? "stayed" : "booked",
      roomTotal: reservation.roomTotal,
    }));
  const counted = stays.filter((stay) => stay.status !== "cancelled");
  return {
    guest: guestView(row.guest, row.customerName ?? null, viewer),
    stays,
    summary: {
      stays: counted.length,
      nights: counted.reduce((sum, stay) => sum + stay.nights, 0),
      roomTotal: round4(counted.reduce((sum, stay) => sum + stay.roomTotal, 0)),
      lastDeparture: counted.reduce<string | null>((last, stay) => (!last || stay.departure > last ? stay.departure : last), null),
    },
  };
}

const COUNTRY = /^[A-Za-z]{2}$/;

/** The problems of a guest, by field (pure). */
export function guestProblems(input: GuestInput): Record<string, string[]> {
  const { problems, add } = problemsBag();
  const name = clean(input.fullName);
  if (!name) add("fullName", "Write the guest's name");
  else if (name.length > 160) add("fullName", "At most 160 characters");
  if (clean(input.phone).length > 40) add("phone", "At most 40 characters");
  if (clean(input.email).length > 160) add("email", "At most 160 characters");
  else if (clean(input.email) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean(input.email))) add("email", "Not an email address");
  if (input.customerId !== undefined && input.customerId !== null && !isId(input.customerId)) add("customerId", "Pick the customer");
  if (input.gender !== undefined && input.gender !== null && !GENDERS.includes(input.gender)) add("gender", "Male, female or other");
  if (input.dateOfBirth !== undefined && input.dateOfBirth !== null && !isDay(input.dateOfBirth)) add("dateOfBirth", "A day as YYYY-MM-DD");
  // BT hotel test fixes (D-796): nobody is born tomorrow (a day of slack for the shop's clock ahead of UTC).
  else if (input.dateOfBirth && input.dateOfBirth > new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)) add("dateOfBirth", "Not a day in the future");
  if (input.nationality !== undefined && input.nationality !== null && input.nationality !== "" && !COUNTRY.test(input.nationality)) add("nationality", "A two-letter country code (BD)");
  if (input.idCountry !== undefined && input.idCountry !== null && input.idCountry !== "" && !COUNTRY.test(input.idCountry)) add("idCountry", "A two-letter country code (BD)");
  if (input.idKind !== undefined && input.idKind !== null && !ID_KINDS.includes(input.idKind)) add("idKind", "NID, passport, birth certificate, driving licence or other");
  const number = clean(input.idNumber);
  if (number.length > 40) add("idNumber", "At most 40 characters");
  if (number && !input.idKind) add("idKind", "Say what the document is");
  if (input.idKind && !number) add("idNumber", "Write the document's number");
  if (input.idKind === "nid" && number && !number.startsWith("••••") && !/^(\d{10}|\d{13}|\d{17})$/.test(number.replace(/[\s-]/g, ""))) add("idNumber", "A Bangladeshi NID has 10, 13 or 17 digits");
  if (input.idExpiry !== undefined && input.idExpiry !== null && !isDay(input.idExpiry)) add("idExpiry", "A day as YYYY-MM-DD");
  for (const key of ["photoUrl", "idImageUrl"] as const) {
    const url = clean(input[key]);
    if (url && (url.length > 500 || !(/^https:\/\//i.test(url) || url.startsWith("/")))) add(key, "An https address or a stored file");
  }
  if (clean(input.address).length > 300) add("address", "At most 300 characters");
  if (clean(input.company).length > 160) add("company", "At most 160 characters");
  if (clean(input.vipNote).length > 300) add("vipNote", "At most 300 characters");
  if (clean(input.note).length > 500) add("note", "At most 500 characters");
  return problems;
}

/** A document number as stored: upper case, the NID's digits only. */
export function documentNumber(kind: HotelIdKind | null | undefined, value: unknown): string | null {
  const text = clean(value).toUpperCase();
  if (!text) return null;
  return kind === "nid" ? text.replace(/[\s-]/g, "") : text;
}

/** HC lane C (D-812): the shop's own country (Settings: the SMS default country, else the shop phone's; a BDT shop: BD). */
export async function shopCountry(): Promise<string | null> {
  const defaults = await readPartyDefaults();
  return defaults.defaultCountry ?? (defaults.currency === "BDT" ? "BD" : null);
}

/** HC lane C (D-812): 409 naming the guest who has the document, so the form offers to open them instead. */
function duplicateGuest(other: { id: string; fullName: string }): ConflictError {
  return new ConflictError(`${other.fullName} is registered with this document already: open their record`, { field: "idNumber", existingGuestId: other.id, existingGuestName: other.fullName });
}

async function guestWithDocument(keys: readonly string[], except: string | null): Promise<{ id: string; fullName: string } | null> {
  if (!keys.length) return null;
  const conditions = [inArray(hotelGuests.idKey, [...keys]), eq(hotelGuests.status, "active")];
  if (except) conditions.push(ne(hotelGuests._id, except));
  const [other] = await db.select({ id: hotelGuests._id, fullName: hotelGuests.fullName }).from(hotelGuests).where(and(...conditions)).limit(1);
  return other ?? null;
}

export async function saveGuest(id: string | null, input: GuestInput, viewer: HotelViewer): Promise<GuestDetail> {
  requireHotel(viewer, [HOTEL_KEYS.reserve, HOTEL_KEYS.setup]);
  failIf(guestProblems(input));
  const guestId = id ? idOrNotFound(id, "Guest not found") : newId();
  const [before] = id ? await db.select().from(hotelGuests).where(eq(hotelGuests._id, guestId)).limit(1) : [];
  if (id && !before) throw new NotFoundError("Guest not found");
  const seesIds = mayHotel(viewer, HOTEL_KEYS.guestIds);
  const kept = before
    ? { idKind: before.idKind, idNumber: before.idNumber, idCountry: before.idCountry, idExpiry: before.idExpiry, idImageUrl: before.idImageUrl }
    : { idKind: null, idNumber: null, idCountry: null, idExpiry: null, idImageUrl: null };
  // The document fields left out stay as they were. Sent without guest_ids, they may only repeat what is there (a masked
  // number sent back is no change); anything else is refused.
  const sentDocument = [input.idKind, input.idNumber, input.idCountry, input.idExpiry, input.idImageUrl].some((value) => value !== undefined);
  let document = kept;
  let documentChanged = false;
  if (sentDocument) {
    const idKind = input.idKind !== undefined ? input.idKind : (kept.idKind ?? null);
    const idNumber = input.idNumber !== undefined ? documentNumber(idKind, input.idNumber) : (kept.idNumber ?? null);
    const idImageUrl = input.idImageUrl !== undefined ? textOrNull(input.idImageUrl) : (kept.idImageUrl ?? null);
    const idCountry = input.idCountry !== undefined ? (textOrNull(input.idCountry)?.toUpperCase() ?? null) : (kept.idCountry ?? null);
    const idExpiry = input.idExpiry !== undefined ? (input.idExpiry ?? null) : (kept.idExpiry ?? null);
    const sameNumber = idNumber === (kept.idNumber ?? null) || (idNumber !== null && idNumber === maskId(kept.idNumber ?? null));
    const changed = idKind !== (kept.idKind ?? null) || !sameNumber || idImageUrl !== (kept.idImageUrl ?? null) || idCountry !== (kept.idCountry ?? null) || idExpiry !== (kept.idExpiry ?? null);
    if (changed && !seesIds) requireHotel(viewer, HOTEL_KEYS.guestIds, "You may not write a guest's identity document");
    if (changed) document = { idKind, idNumber: sameNumber ? (kept.idNumber ?? null) : idNumber, idCountry, idExpiry, idImageUrl };
    documentChanged = changed;
    if ((document.idKind === null) !== (document.idNumber === null)) throw new ValidationError({ idNumber: ["Give the document's kind and number together"] });
  }
  // HC lane C (D-812, HC-07): a new or changed document takes its issuing country (never the nationality) and its key; another
  // active guest with the key is 409 naming them. Left as it was, the key stays as it was (an old duplicate edits freely).
  let idKey: string | null | undefined;
  if (documentChanged || !id) {
    if (document.idKind && document.idNumber) {
      const issuing = issuingCountryOf(document.idKind, document.idCountry, await shopCountry());
      if (issuing.problem) throw new ValidationError({ idCountry: [issuing.problem] });
      document = { ...document, idCountry: issuing.country };
      const keys = documentKeysOf(document.idKind, issuing.country, document.idNumber);
      idKey = keys[0] ?? null;
      const other = await guestWithDocument(keys, id ? guestId : null);
      if (other) throw duplicateGuest(other);
    } else idKey = null;
  }
  const customerId = input.customerId ? input.customerId.toLowerCase() : null;
  if (customerId) {
    const [customer] = await db.select({ id: customers._id }).from(customers).where(eq(customers._id, customerId)).limit(1);
    if (!customer) throw new ValidationError({ customerId: ["Customer not found"] });
  }
  const values = {
    customerId,
    fullName: clean(input.fullName),
    phone: textOrNull(input.phone),
    email: textOrNull(input.email)?.toLowerCase() ?? null,
    gender: input.gender ?? null,
    dateOfBirth: input.dateOfBirth ?? null,
    nationality: textOrNull(input.nationality)?.toUpperCase() ?? null,
    ...document,
    ...(idKey !== undefined ? { idKey } : {}),
    photoUrl: textOrNull(input.photoUrl),
    address: textOrNull(input.address),
    company: textOrNull(input.company),
    vip: input.vip ?? false,
    vipNote: textOrNull(input.vipNote),
    note: textOrNull(input.note),
  };
  try {
    if (id) await db.update(hotelGuests).set({ ...values, updatedAt: new Date() }).where(eq(hotelGuests._id, guestId));
    else await db.insert(hotelGuests).values({ _id: guestId, ...values });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const other = idKey ? await guestWithDocument([idKey], guestId) : null;
      if (other) throw duplicateGuest(other);
      throw new ValidationError({ idNumber: ["A guest with this document is registered already"] });
    }
    throw error;
  }
  return readGuest(guestId, viewer);
}

export async function setGuestStatus(id: string, status: "active" | "archived", viewer: HotelViewer): Promise<GuestDetail> {
  requireHotel(viewer, [HOTEL_KEYS.reserve, HOTEL_KEYS.setup]);
  const guestId = idOrNotFound(id, "Guest not found");
  try {
    // D-871 (hotel port T4): a merged guest stays archived: their papers and stays are the kept guest's.
    const [guest] = await db.select({ mergedIntoId: hotelGuests.mergedIntoId }).from(hotelGuests).where(eq(hotelGuests._id, guestId)).limit(1);
    if (status === "active" && guest?.mergedIntoId) throw new ConflictError("This guest was merged into another one: open that record");
    const [row] = await db.update(hotelGuests).set({ status, updatedAt: new Date() }).where(eq(hotelGuests._id, guestId)).returning({ id: hotelGuests._id });
    if (!row) throw new NotFoundError("Guest not found");
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError({ idNumber: ["An active guest has this document"] });
    throw error;
  }
  return readGuest(guestId, viewer);
}

// ------------------------------------------------------------------ HC lane C (D-812, HC-07, Q8): old duplicates and merging

export interface DuplicateGroup {
  /** The document as the list compares it (`kind:COUNTRY:NUMBER`), the number masked without `hotel.guest_ids`. */
  key: string;
  idKind: HotelIdKind;
  guests: Array<GuestView & { stays: number; createdAt: string }>;
}

/** Active guests sharing a document (registered before the one-per-document rule), oldest first; at most 100 groups. */
export async function guestDuplicates(viewer: HotelViewer): Promise<DuplicateGroup[]> {
  requireHotel(viewer, [HOTEL_KEYS.reserve, HOTEL_KEYS.setup]);
  const country = await shopCountry();
  const rows = await db
    .select({ guest: hotelGuests, customerName: customers.name })
    .from(hotelGuests)
    .leftJoin(customers, eq(customers._id, hotelGuests.customerId))
    .where(and(eq(hotelGuests.status, "active"), isNotNull(hotelGuests.idNumber)))
    .limit(5000);
  const groups = duplicateGroups(rows.map((row) => ({ id: row.guest._id, key: duplicateKeyOf(row.guest.idKind, row.guest.idCountry, row.guest.idNumber, country), createdAt: row.guest.createdAt, row }))).slice(0, 100);
  const ids = groups.flatMap((group) => group.guests.map((guest) => guest.id));
  const stays = ids.length
    ? await db.select({ guestId: hotelReservationGuests.guestId }).from(hotelReservationGuests).where(and(inArray(hotelReservationGuests.guestId, ids), eq(hotelReservationGuests.status, "active")))
    : [];
  const stayCount = new Map<string, number>();
  for (const stay of stays) stayCount.set(stay.guestId, (stayCount.get(stay.guestId) ?? 0) + 1);
  const seesIds = mayHotel(viewer, HOTEL_KEYS.guestIds);
  return groups.map((group) => {
    const [kind, issuer, number] = group.key.split(":");
    return {
      key: `${kind}:${issuer}:${seesIds ? number : (maskId(number ?? null) ?? "")}`,
      idKind: kind as HotelIdKind,
      guests: group.guests.map((guest) => ({ ...guestView(guest.row.guest, guest.row.customerName ?? null, viewer), stays: stayCount.get(guest.id) ?? 0, createdAt: guest.createdAt.toISOString() })),
    };
  });
}

/**
 * Merges one guest into another (Q8): the stays, the rooms' primary guest and the empty details of the kept guest come from
 * the merged one, which is archived (`merged_into_id`, its document key freed); the kept guest then takes its document's key.
 * `hotel.reserve` or `hotel.setup`, and `hotel.guest_ids` (the two documents are compared). Activity log: hotelGuest.
 */
export async function mergeGuests(input: { keepId: string; mergeId: string }, actor: { viewer: HotelViewer; audit: AuditContext }): Promise<GuestDetail> {
  const viewer = actor.viewer;
  requireHotel(viewer, [HOTEL_KEYS.reserve, HOTEL_KEYS.setup]);
  requireHotel(viewer, HOTEL_KEYS.guestIds, "Merging guests compares their documents: you need to see guests' identity numbers");
  const keepId = idOrNotFound(input.keepId, "Guest not found");
  const mergeId = idOrNotFound(input.mergeId, "Guest not found");
  if (keepId === mergeId) throw new ValidationError({ mergeId: ["Pick another guest to merge"] });
  const country = await shopCountry();
  await withTransaction("hotel.guest.merge", async (tx) => {
    const rows = await tx.select().from(hotelGuests).where(inArray(hotelGuests._id, [keepId, mergeId])).for("update");
    const keep = rows.find((row) => row._id === keepId);
    const merged = rows.find((row) => row._id === mergeId);
    if (!keep || !merged) throw new NotFoundError("Guest not found");
    if (keep.status !== "active" || merged.status !== "active") throw new ConflictError("Both guests must be active to merge");
    const now = new Date();
    // Stays: the merged guest's links move to the kept guest, but where the kept one is on the booking already.
    const links = await tx.select().from(hotelReservationGuests).where(and(inArray(hotelReservationGuests.guestId, [keepId, mergeId]), eq(hotelReservationGuests.status, "active")));
    const keptOn = new Set(links.filter((link) => link.guestId === keepId).map((link) => link.reservationId));
    for (const link of links.filter((entry) => entry.guestId === mergeId)) {
      if (keptOn.has(link.reservationId)) await tx.update(hotelReservationGuests).set({ status: "void", updatedAt: now }).where(eq(hotelReservationGuests._id, link._id));
      else await tx.update(hotelReservationGuests).set({ guestId: keepId, updatedAt: now }).where(eq(hotelReservationGuests._id, link._id));
    }
    await tx.update(hotelReservationRooms).set({ guestId: keepId, updatedAt: now }).where(eq(hotelReservationRooms.guestId, mergeId));
    const documents = await movePapersIn(tx, mergeId, keepId);
    // The merged guest leaves first (its key freed), then the kept one takes what it lacked.
    const note = [merged.note, `Merged into ${keep.fullName}`].filter(Boolean).join(" · ").slice(0, 500);
    await tx.update(hotelGuests).set({ status: "archived", idKey: null, mergedIntoId: keepId, note, updatedAt: now }).where(eq(hotelGuests._id, mergeId));
    const takesDocument = !keep.idKind && Boolean(merged.idKind);
    const document = takesDocument
      ? { idKind: merged.idKind, idNumber: merged.idNumber, idCountry: merged.idCountry, idExpiry: merged.idExpiry, idImageUrl: merged.idImageUrl }
      : { idKind: keep.idKind, idNumber: keep.idNumber, idCountry: keep.idCountry, idExpiry: keep.idExpiry ?? merged.idExpiry, idImageUrl: keep.idImageUrl ?? merged.idImageUrl };
    const keys = document.idKind && document.idNumber ? documentKeysOf(document.idKind, document.idCountry || issuingCountryOf(document.idKind, null, country).country, document.idNumber) : [];
    let idKey = keep.idKey ?? null;
    if (!idKey && keys.length) {
      const [other] = await tx.select({ id: hotelGuests._id }).from(hotelGuests).where(and(inArray(hotelGuests.idKey, keys), eq(hotelGuests.status, "active"), ne(hotelGuests._id, keepId))).limit(1);
      if (!other) idKey = keys[0] ?? null;
    }
    await tx
      .update(hotelGuests)
      .set({
        ...document,
        idKey,
        customerId: keep.customerId ?? merged.customerId ?? null,
        phone: keep.phone ?? merged.phone ?? null,
        email: keep.email ?? merged.email ?? null,
        gender: keep.gender ?? merged.gender ?? null,
        dateOfBirth: keep.dateOfBirth ?? merged.dateOfBirth ?? null,
        nationality: keep.nationality ?? merged.nationality ?? null,
        photoUrl: keep.photoUrl ?? merged.photoUrl ?? null,
        address: keep.address ?? merged.address ?? null,
        company: keep.company ?? merged.company ?? null,
        vip: keep.vip || merged.vip,
        vipNote: keep.vipNote ?? merged.vipNote ?? null,
        updatedAt: now,
      })
      .where(eq(hotelGuests._id, keepId));
    await audit(actor.audit, { action: "UPDATE", resource: "hotelGuest", resourceId: keepId, resourceName: keep.fullName, metadata: { event: "merged", mergedId: mergeId, mergedName: merged.fullName, stays: links.filter((link) => link.guestId === mergeId).length, documents } }, { tx });
  });
  return readGuest(keepId, viewer);
}

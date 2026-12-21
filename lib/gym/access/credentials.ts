import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, GYM_STORED_CREDENTIAL_KINDS, gymCredentials, gymMembers, type GymCredentialKind, type GymStoredCredentialKind } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, uniqueViolationConstraint } from "../../api/errors";
import { resolveTag, type TagActor } from "../../tags/tags";
import { actorId, clean, failIf, idOrNotFound, problemsBag, READ_ACCESS, requireAny, textOrNull, WRITE_GATE, type GymViewer } from "../gym-access";
import { guestPassIdOf, normalizeReaderValue } from "./access-rules";

/**
 * BT Wave 2 G2 Gym & Club (D-782): what a gate or the desk read, turned into a person.
 *
 * - The member card and its QR are Lane S's tags (kind `member_card`, D-778): `resolveTag` (never edited here) answers the
 *   tag and its subject; a card names the customer (subject `customer`) or a membership (its customer). A card that was
 *   replaced, lost or retired does not open the gate (`card_inactive`), even when its successor is active.
 * - A typed member no. is the member record's (`gym_members.member_no`, any case).
 * - An RFID card's UID and a fingerprint reader's enrolled id are `gym_credentials` (the reader sends the string). An RFID
 *   card may also be issued as the member's tag with its UID as the code: the tag is looked up too.
 * - A guest pass's QR is `GP-<pass id>`.
 * With no kind given the order is: guest pass, tag, member no., stored credential.
 */

export interface ResolvedCredential {
  kind: GymCredentialKind;
  text: string;
  customerId: string | null;
  guestPassId: string | null;
  /** Why no person was found (null: found). */
  problem: "unknown_credential" | "card_inactive" | null;
}

const found = (kind: GymCredentialKind, text: string, customerId: string): ResolvedCredential => ({ kind, text, customerId, guestPassId: null, problem: null });
const unknown = (kind: GymCredentialKind, text: string, problem: ResolvedCredential["problem"] = "unknown_credential"): ResolvedCredential => ({ kind, text, customerId: null, guestPassId: null, problem });

async function byMemberNo(text: string, executor: Executor): Promise<string | null> {
  const value = text.trim();
  if (!value || value.length > 40) return null;
  const [row] = await executor.select({ customerId: gymMembers.customerId }).from(gymMembers).where(sql`lower(${gymMembers.memberNo}) = lower(${value})`).limit(1);
  return row?.customerId ?? null;
}

async function byStored(kind: GymStoredCredentialKind | null, text: string, executor: Executor): Promise<string | null> {
  const value = normalizeReaderValue(text);
  if (!value) return null;
  const where = kind ? and(eq(gymCredentials.kind, kind), eq(gymCredentials.value, value), eq(gymCredentials.status, "active")) : and(eq(gymCredentials.value, value), eq(gymCredentials.status, "active"));
  const [row] = await executor.select({ customerId: gymCredentials.customerId }).from(gymCredentials).where(where).limit(1);
  return row?.customerId ?? null;
}

/** A member card's tag: its customer, or a refusal when the card is no longer active; null when it is not a member card. */
async function byTag(text: string, options: { locationId?: string | null; actor?: TagActor | null }): Promise<ResolvedCredential | null> {
  const resolution = await resolveTag(text, options);
  if (!resolution.found || !resolution.tag || resolution.tag.kind !== "member_card") return null;
  if (!resolution.active) return unknown("card", text, "card_inactive");
  const customerId = resolution.tag.subjectType === "customer" ? resolution.tag.subjectId : (resolution.subject?.customerId ?? null);
  return customerId ? found("card", text, customerId) : unknown("card", text);
}

/**
 * The person behind a credential (see the module comment). `actor` and `locationId` let a desk's card scan write Lane S's
 * `scanned` event; a gate's read writes none (the entry log has it).
 */
export async function resolveCredential(raw: string, kind: GymCredentialKind | null | undefined, options: { locationId?: string | null; actor?: TagActor | null; executor?: Executor } = {}): Promise<ResolvedCredential> {
  const executor = options.executor ?? db;
  const text = typeof raw === "string" ? raw.trim().slice(0, 200) : "";
  const asKind: GymCredentialKind = kind ?? "card";
  if (!text) return unknown(asKind, text);
  const passId = guestPassIdOf(text);
  if (passId) return { kind: "guest_pass", text, customerId: null, guestPassId: passId, problem: null };
  if (kind === "guest_pass") return unknown("guest_pass", text);
  if (kind === "member_no") {
    const customerId = await byMemberNo(text, executor);
    return customerId ? found("member_no", text, customerId) : unknown("member_no", text);
  }
  if (kind === "rfid" || kind === "fingerprint") {
    const customerId = await byStored(kind, text, executor);
    if (customerId) return found(kind, text, customerId);
    if (kind === "rfid") {
      const tag = await byTag(text, options);
      if (tag) return { ...tag, kind: "rfid" };
    }
    return unknown(kind, text);
  }
  // A card, a QR or nothing said: the tag first, then a member no., then a reader's id.
  const tag = await byTag(text, options);
  if (tag) return { ...tag, kind: asKind === "qr" ? "qr" : "card" };
  const member = await byMemberNo(text, executor);
  if (member) return found("member_no", text, member);
  const stored = await byStored(null, text, executor);
  if (stored) return found(asKind, text, stored);
  return unknown(asKind, text);
}

// ------------------------------------------------------------------ a member's RFID and fingerprint ids

export interface CredentialView {
  id: string;
  customerId: string;
  kind: GymStoredCredentialKind;
  /** The last four characters only. */
  hint: string;
  label: string | null;
  status: "active" | "removed";
  createdAt: string;
  removedAt: string | null;
}

const viewOf = (row: typeof gymCredentials.$inferSelect): CredentialView => ({
  id: row._id,
  customerId: row.customerId,
  kind: row.kind,
  hint: row.value.length <= 4 ? row.value : `…${row.value.slice(-4)}`,
  label: row.label ?? null,
  status: row.status,
  createdAt: row.createdAt.toISOString(),
  removedAt: row.removedAt?.toISOString() ?? null,
});

export async function credentialsOf(customerId: string, viewer: GymViewer): Promise<CredentialView[]> {
  requireAny(viewer, READ_ACCESS);
  const id = idOrNotFound(customerId, "Customer");
  const rows = await db.select().from(gymCredentials).where(eq(gymCredentials.customerId, id)).orderBy(desc(gymCredentials.createdAt)).limit(100);
  return rows.map(viewOf);
}

/** Enrols an RFID UID or a fingerprint id for a customer; the same id active for someone else is 409. */
export async function addCredential(customerId: string, input: { kind: string; value: string; label?: string | null }, viewer: GymViewer): Promise<CredentialView> {
  requireAny(viewer, WRITE_GATE);
  const id = idOrNotFound(customerId, "Customer");
  const { problems, add } = problemsBag();
  if (!(GYM_STORED_CREDENTIAL_KINDS as readonly string[]).includes(input.kind)) add("kind", "rfid or fingerprint");
  const value = normalizeReaderValue(input.value);
  if (!value || value.length < 3) add("value", "The reader's id, at least 3 characters");
  failIf(problems);
  const [customer] = await db.select({ id: customers._id }).from(customers).where(eq(customers._id, id)).limit(1);
  if (!customer) throw new NotFoundError("Customer");
  try {
    const [row] = await db
      .insert(gymCredentials)
      .values({ customerId: id, kind: input.kind as GymStoredCredentialKind, value, label: textOrNull(clean(input.label), 80), createdBy: actorId(viewer) })
      .returning();
    return viewOf(row!);
  } catch (error) {
    if (uniqueViolationConstraint(error) === "gym_credentials_value_key") throw new ConflictError("This id is already enrolled for a member", { gymRefusal: "credential_taken" });
    throw error;
  }
}

export async function removeCredential(credentialId: string, viewer: GymViewer): Promise<CredentialView> {
  requireAny(viewer, WRITE_GATE);
  const id = idOrNotFound(credentialId, "Credential");
  const [row] = await db
    .update(gymCredentials)
    .set({ status: "removed", removedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(gymCredentials._id, id), eq(gymCredentials.status, "active")))
    .returning();
  if (row) return viewOf(row);
  const [existing] = await db.select().from(gymCredentials).where(eq(gymCredentials._id, id)).limit(1);
  if (!existing) throw new NotFoundError("Credential");
  return viewOf(existing);
}

import { eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, gymMembers } from "@/lib/pg/schema";
import { NotFoundError, ValidationError } from "../../api/errors";
import { printTagLabels, type TagLabelPrintResult } from "../../tags/tag-labels";
import type { TagLabelFormat } from "../../tags/tag-rules";
import { issueTag, markTagLost, readTag, reissueTag, tagsOfSubject, type TagActor, type TagView } from "../../tags/tags";
import { clean, idOrNotFound, READ_ACCESS, requireAny, textOrNull, type GymViewer } from "../gym-access";
import { guestPassCode } from "../access/access-rules";

/**
 * BT Wave 2 G2 Gym & Club (D-782, 09 "Member record and card"): the member card is Lane S's tag (D-778) of kind
 * `member_card` whose subject is the member's customer, labelled "M00012 · Name": `issueTag` numbers it `MC-000012` (or
 * keeps the code already printed or encoded on a card, an RFID card's UID too), one active card per customer (a second is
 * 409 from the tag registry), `markTagLost` or `reissueTag` replaces it (the old card stops opening the gate), and
 * `printTagLabels` prints it (barcode and QR carry the code; a print job at the branch's printer, or the labels for the
 * browser). The gate and the desk read it through `resolveTag` (access/credentials.ts). This file never edits the tags.
 *
 * Cards are issued, replaced and printed with `gym.members` or `gym.gate` (the desk hands a card over); read with any gym key.
 */

const WRITE_CARDS = ["gym.members", "gym.gate"] as const;
const tagActor = (viewer: GymViewer): TagActor => ({ userId: viewer.userId, scope: viewer.scope });

async function memberLabel(customerId: string): Promise<string> {
  const [row] = await db.select({ name: customers.name, memberNo: gymMembers.memberNo }).from(customers).leftJoin(gymMembers, eq(gymMembers.customerId, customers._id)).where(eq(customers._id, customerId)).limit(1);
  if (!row) throw new NotFoundError("Customer");
  if (!row.memberNo) throw new ValidationError({ customerId: ["Make the customer a member first"] });
  return `${row.memberNo} · ${row.name}`.slice(0, 200);
}

/** A customer's member cards, the active one first. */
export async function memberCardsOf(customerId: string, viewer: GymViewer): Promise<TagView[]> {
  requireAny(viewer, READ_ACCESS);
  const id = idOrNotFound(customerId, "Customer");
  return (await tagsOfSubject("customer", id)).filter((tag) => tag.kind === "member_card");
}

/** Issues the member's card (the next `MC-` number, or `code` as printed or encoded on the card). */
export async function issueMemberCard(customerId: string, input: { code?: string | null; locationId?: string | null; note?: string | null }, viewer: GymViewer): Promise<TagView> {
  requireAny(viewer, WRITE_CARDS);
  const id = idOrNotFound(customerId, "Customer");
  const subjectLabel = await memberLabel(id);
  return issueTag(
    { kind: "member_card", subjectType: "customer", subjectId: id, subjectLabel, code: clean(input.code) || null, locationId: input.locationId ?? null, note: textOrNull(input.note, 300) },
    tagActor(viewer),
  );
}

async function memberCard(tagId: string): Promise<TagView> {
  const tag = await readTag(idOrNotFound(tagId, "Card"));
  if (tag.kind !== "member_card" || tag.subjectType !== "customer") throw new NotFoundError("Card");
  return tag;
}

/** A card lost (a new one issued unless `reissue` is false) or worn out (`reissue`): the old one stops opening the gate. */
export async function replaceMemberCard(tagId: string, input: { lost?: boolean; reason?: string | null; code?: string | null; locationId?: string | null; reissue?: boolean }, viewer: GymViewer): Promise<TagView> {
  requireAny(viewer, WRITE_CARDS);
  const tag = await memberCard(tagId);
  const code = clean(input.code) || null;
  if (input.lost) return markTagLost(tag.id, { reason: textOrNull(input.reason, 300), reissue: input.reissue !== false, code, locationId: input.locationId ?? null }, tagActor(viewer));
  return reissueTag(tag.id, { reason: textOrNull(input.reason, 300), code, locationId: input.locationId ?? null }, tagActor(viewer));
}

/** Prints member cards: a label job at the branch (or a printer device), and the labels for the browser. */
export async function printMemberCards(input: { tagIds: readonly string[]; format?: TagLabelFormat; copies?: number; locationId?: string | null; targetDeviceId?: string | null }, viewer: GymViewer): Promise<TagLabelPrintResult> {
  requireAny(viewer, WRITE_CARDS);
  if (!Array.isArray(input.tagIds) || input.tagIds.length === 0) throw new ValidationError({ tagIds: ["Choose the cards to print"] });
  for (const tagId of input.tagIds) await memberCard(tagId);
  return printTagLabels({ tagIds: input.tagIds, format: input.format, copies: input.copies, size: "card", locationId: input.locationId ?? null, targetDeviceId: input.targetDeviceId ?? null }, tagActor(viewer));
}

/** What a guest pass's QR carries (`GP-<id>`), for the desk to print or show. */
export const guestPassQr = (passId: string): string => guestPassCode(idOrNotFound(passId, "Guest pass"));

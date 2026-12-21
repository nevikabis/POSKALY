import { and, desc, eq } from "drizzle-orm";
import { ctrEventChanges, ctrEventTerms, ctrEvents, type CateringTermsLine } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import { ConflictError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { newId } from "@/lib/ids";
import { round4, type CateringActor } from "../catering-actor";
import { eventOfQuotation, readEvent } from "./event-read";
import { sessionShares } from "./event-rules";
import { recordChangeInTx, setEventStatusInTx, touchEventInTx } from "./event-status";

/**
 * BT C1 Catering (D-805): what Posify's quotations ask of catering (quotations.ts and the sales orders call these; this file
 * imports nothing of the quotations, so the two never load each other): the accepted terms of an event's quotation, and the
 * refusal to sell such a quotation apart (event-quotation.ts says how an event is quoted).
 */

export interface InstalmentSplit {
  label: string;
  percent: number;
  /** The day it falls due (null: on the first session's day). */
  due: string | null;
}

export interface QuotedDetail {
  quotationId: string;
  revision: number;
  total: number;
  /** Each quotation line's session, by position. */
  lineSessions: Array<string | null>;
  instalments: InstalmentSplit[];
}

/** The latest `quoted` history line of this quotation (its line → session map and instalments), in the caller's transaction. */
async function quotedDetailOf(tx: Tx, eventId: string, quotationId: string): Promise<QuotedDetail | null> {
  const rows = await tx.select({ detail: ctrEventChanges.detail }).from(ctrEventChanges).where(and(eq(ctrEventChanges.eventId, eventId), eq(ctrEventChanges.kind, "quoted"))).orderBy(desc(ctrEventChanges.createdAt)).limit(20);
  for (const row of rows) {
    const detail = row.detail as Partial<QuotedDetail>;
    if (detail.quotationId === quotationId && Array.isArray(detail.lineSessions)) return { quotationId, revision: Number(detail.revision ?? 0), total: Number(detail.total ?? 0), lineSessions: detail.lineSessions, instalments: Array.isArray(detail.instalments) ? detail.instalments : [] };
  }
  return null;
}

/**
 * The quotations' accept hook (quotations.ts `transitionQuotation`, inside its transaction): an event's quotation accepted
 * writes the event's terms. Any other quotation: nothing.
 */
export async function cateringQuotationAcceptedInTx(
  tx: Tx,
  quotation: { _id: string; number: string; revision: number; total: number | string; terms: string | null; lines: ReadonlyArray<{ productId: string; variantId: string | null; name: string; qty: number | string; unitPrice: number | string; amount: number | string }> },
  by: { userId: string; permissions: readonly string[]; audit: AuditContext },
): Promise<void> {
  const linked = await eventOfQuotation(quotation._id, tx);
  if (!linked) return;
  const [row] = await tx.select().from(ctrEvents).where(eq(ctrEvents._id, linked._id)).limit(1).for("update");
  if (!row) return;
  if (row.status === "cancelled" || row.status === "closed") throw new ConflictError(`This quotation is for catering event ${row.number}, which is ${row.status}`);
  const actor: CateringActor = { operator: { id: by.userId, name: "", isOwner: false, permissions: by.permissions }, scope: { locationIds: null }, audit: by.audit };
  const quoted = await quotedDetailOf(tx, row._id, quotation._id);
  // The line → session map holds while the quotation's lines are the ones quoted (a hand revision on the quotations page loses it).
  const mapped = quoted && quoted.lineSessions.length === quotation.lines.length ? quoted.lineSessions : null;
  const lines: CateringTermsLine[] = quotation.lines.map((line, index) => ({
    productId: line.productId,
    variantId: line.variantId ?? null,
    name: line.name,
    qty: Number(line.qty),
    unitPrice: Number(line.unitPrice),
    amount: Number(line.amount),
    sessionId: mapped?.[index] ?? null,
  }));
  const total = round4(Number(quotation.total));
  const view = await readEvent(row._id, tx);
  const fallback = view.sessions.filter((session) => session.status !== "cancelled").map((session) => ({ sessionId: session.id, total: session.total }));
  const sessionTotals = sessionShares(lines, total, fallback);
  const instalments = quoted?.instalments?.length ? quoted.instalments : [{ label: "Full payment", percent: 100, due: null }];
  const termsId = newId();
  const inserted = await tx
    .insert(ctrEventTerms)
    .values({ _id: termsId, eventId: row._id, quotationId: quotation._id, revision: quotation.revision, acceptedAt: new Date(), acceptedBy: by.userId || null, lines, terms: quotation.terms, total, sessionTotals, instalments })
    .onConflictDoNothing()
    .returning({ id: ctrEventTerms._id });
  const [terms] = inserted.length ? inserted : await tx.select({ id: ctrEventTerms._id }).from(ctrEventTerms).where(and(eq(ctrEventTerms.eventId, row._id), eq(ctrEventTerms.quotationId, quotation._id), eq(ctrEventTerms.revision, quotation.revision))).limit(1);
  await touchEventInTx(tx, row._id, { termsId: terms!.id, contractTotal: total });
  if (row.status === "inquiry") await setEventStatusInTx(tx, row._id, "quoted", actor);
  await recordChangeInTx(tx, { eventId: row._id, kind: "terms_accepted", detail: { quotationId: quotation._id, number: quotation.number, revision: quotation.revision, total, before: Number(row.contractTotal) } }, actor);
  await audit(actor.audit, { action: "UPDATE", resource: "cateringEvent", resourceId: row._id, resourceName: row.number, changes: { before: { contractTotal: Number(row.contractTotal) }, after: { contractTotal: total, termsId: terms!.id }, summary: `Event ${row.number}: quotation ${quotation.number} accepted` } }, { tx });
}

/** 409 for a quotation an event was quoted with: it is sold by the event's final bill, never at the counter or as an order. */
export async function assertNotCateringQuotation(quotationId: string): Promise<void> {
  const linked = await eventOfQuotation(quotationId);
  if (linked) throw new ConflictError(`This quotation is catering event ${linked.number}'s: its bill is made when the event closes`, { eventId: linked._id });
}

/** For the quotations page: the event a quotation belongs to (its badge), or null. */
export async function eventBadgeOfQuotation(quotationId: string): Promise<{ id: string; number: string; status: string } | null> {
  const linked = await eventOfQuotation(quotationId);
  return linked ? { id: linked._id, number: linked.number, status: linked.status } : null;
}

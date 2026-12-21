import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { supplierSchemeClaims, supplierSchemeEntries, supplierSchemeSettlements, supplierSchemes, type SupplierSchemeClaimStatus } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { ConflictError, isUniqueViolation, NotFoundError, ValidationError } from "../../api/errors";
import { audit, auditCreate } from "../../audit";
import { isValidId, newId } from "../../ids";
import { createStockAdjustment } from "../../inventory/adjustments";
import { quantizeToCurrency } from "../../intl/money";
import { nextDocumentNumber, prepareDocumentNumber } from "@/lib/port-shims/numbering";
import { purchasingSettings } from "../../purchasing/purchasing-context";
import { buildSupplierRefund } from "../../purchasing/supplier-refunds";
import { findSupplierForPurchase } from "../../suppliers/suppliers";
import { assertSchemePermission, assertSchemesOn, SCHEME_CLAIM_PERMISSION, SCHEME_VIEW_PERMISSION, type SchemeActor, type SchemeViewer } from "./scheme-access";
import { postSchemeSourcesAfterCommit, queueSchemePosting, schemeSettlementSource } from "./scheme-postings";
import { claimStatusOf, roundQty, schemeFigures, settlementProblem } from "./scheme-rules";

/**
 * BT W3 Wholesale (D-765; 04-wholesale "Free goods & scheme settlement"): claiming a supplier's schemes and recording
 * what it gave back.
 *
 * - **a claim** takes every unclaimed entry of one supplier within a period of business days (accruals and the reversals
 *   returns made), in one transaction with the entries locked, and sends their sum (above zero) as one document, `SCL-…`.
 *   A claim nothing was recovered on may be cancelled: its entries are free for the next.
 * - **a settlement** recovers a claim in part or in whole: money into a cash or bank account, checked and recorded as a
 *   supplier's refund is (purchasing/supplier-refunds.ts `buildSupplierRefund`: at most what is left, never dated before
 *   the claim or in the future), or goods into stock at a branch (a stock adjustment `found`, inventory/adjustments.ts,
 *   valued as the ledger values them) at the value agreed with the supplier. The claim's status follows: `partly_settled`,
 *   then `settled`. Each settlement posts its journal after the commit (scheme-postings.ts). A supplier's credit note
 *   against its bills is lane W2's and not used here.
 * - **the report** per scheme: the free units and value given, the supplier's part accrued (net of returns), claimed,
 *   recovered (a claim's recovery shared over its schemes by their part of it) and still outstanding.
 *
 * A request key makes a retried claim or settlement return what the first made.
 */

const CLAIM_KIND = "schemeClaim";
const CLAIM_PREFIX = "SCL-";
const DAY = /^\d{4}-\d{2}-\d{2}$/;

type ClaimRow = typeof supplierSchemeClaims.$inferSelect;
type SettlementRow = typeof supplierSchemeSettlements.$inferSelect;

export interface SchemeClaimView {
  id: string;
  number: string;
  supplier: { id: string; name: string };
  fromDay: string;
  toDay: string;
  amount: number;
  recoveredAmount: number;
  outstanding: number;
  status: SupplierSchemeClaimStatus;
  note: string | null;
  createdBy: string | null;
  createdAt: string;
  entries: Array<{ id: string; schemeId: string; schemeName: string; kind: "accrual" | "reversal"; saleNumber: string; day: string; freeQty: number; amount: number }>;
  settlements: Array<{ id: string; kind: "money" | "goods"; amount: number; at: string; accountId: string | null; productId: string | null; qty: number | null; locationId: string | null; adjustmentId: string | null; reference: string | null; by: string | null }>;
}

async function claimView(row: ClaimRow, currency: string): Promise<SchemeClaimView> {
  const [entries, settlements, supplier] = await Promise.all([
    db
      .select({ entry: supplierSchemeEntries, schemeName: supplierSchemes.name })
      .from(supplierSchemeEntries)
      .innerJoin(supplierSchemes, eq(supplierSchemes._id, supplierSchemeEntries.schemeId))
      .where(eq(supplierSchemeEntries.claimId, row._id))
      .orderBy(asc(supplierSchemeEntries.day), asc(supplierSchemeEntries._id)),
    db.select().from(supplierSchemeSettlements).where(eq(supplierSchemeSettlements.claimId, row._id)).orderBy(asc(supplierSchemeSettlements.at), asc(supplierSchemeSettlements._id)),
    findSupplierForPurchase(row.supplierId),
  ]);
  return {
    id: row._id,
    number: row.number,
    supplier: { id: row.supplierId, name: supplier?.name ?? "" },
    fromDay: row.fromDay,
    toDay: row.toDay,
    amount: row.amount,
    recoveredAmount: row.recoveredAmount,
    outstanding: row.status === "cancelled" ? 0 : quantizeToCurrency(row.amount - row.recoveredAmount, currency),
    status: row.status,
    note: row.note ?? null,
    createdBy: row.createdByName ?? null,
    createdAt: row.createdAt.toISOString(),
    entries: entries.map(({ entry, schemeName }) => ({ id: entry._id, schemeId: entry.schemeId, schemeName, kind: entry.kind, saleNumber: entry.saleNumber, day: entry.day, freeQty: entry.freeQty, amount: entry.amount })),
    settlements: settlements.map((settlement: SettlementRow) => ({
      id: settlement._id,
      kind: settlement.kind,
      amount: settlement.amount,
      at: settlement.at.toISOString(),
      accountId: settlement.accountId ?? null,
      productId: settlement.productId ?? null,
      qty: settlement.qty ?? null,
      locationId: settlement.locationId ?? null,
      adjustmentId: settlement.adjustmentId ?? null,
      reference: settlement.reference ?? null,
      by: settlement.byName ?? null,
    })),
  };
}

async function claimRow(id: string): Promise<ClaimRow> {
  if (!isValidId(id)) throw new NotFoundError("Claim");
  const [row] = await db.select().from(supplierSchemeClaims).where(eq(supplierSchemeClaims._id, id.toLowerCase())).limit(1);
  if (!row) throw new NotFoundError("Claim");
  return row;
}

const ownKey = (actor: SchemeViewer, key: string | null | undefined) => {
  const trimmed = key?.trim();
  return trimmed ? `${actor.userId ?? "system"}:${trimmed}`.slice(0, 200) : null;
};

/** Claims a supplier's unclaimed entries within the period. 400 when they come to nothing to claim. */
export async function createSchemeClaim(
  input: { supplierId: string; fromDay: string; toDay: string; note?: string | null; requestKey?: string | null },
  actor: SchemeActor,
): Promise<SchemeClaimView> {
  await assertSchemesOn();
  assertSchemePermission(actor, SCHEME_CLAIM_PERMISSION, "claim supplier schemes");
  const errors: Record<string, string[]> = {};
  if (!isValidId(input.supplierId)) errors.supplierId = ["Choose a supplier"];
  if (!DAY.test(String(input.fromDay ?? ""))) errors.fromDay = ["Choose a day"];
  if (!DAY.test(String(input.toDay ?? ""))) errors.toDay = ["Choose a day"];
  else if (DAY.test(String(input.fromDay ?? "")) && input.toDay < input.fromDay) errors.toDay = ["On or after the first day"];
  if (input.note && input.note.length > 500) errors.note = ["At most 500 characters"];
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const { currency } = await purchasingSettings();
  const requestKey = ownKey(actor, input.requestKey);
  if (requestKey) {
    const [existing] = await db.select().from(supplierSchemeClaims).where(eq(supplierSchemeClaims.requestKey, requestKey)).limit(1);
    if (existing) return claimView(existing, currency);
  }
  const supplier = await findSupplierForPurchase(input.supplierId);
  if (!supplier) throw new ValidationError({ supplierId: ["Choose a supplier"] });
  const supplierId = supplier.id.toLowerCase();
  await prepareDocumentNumber({ kind: CLAIM_KIND, prefix: CLAIM_PREFIX, seedFrom: { column: supplierSchemeClaims.number } });
  const id = newId();
  let number = "";
  let amount = 0;
  try {
    await withTransaction("wholesale.scheme.claim", async (tx) => {
      const open = and(eq(supplierSchemeEntries.supplierId, supplierId), isNull(supplierSchemeEntries.claimId), gte(supplierSchemeEntries.day, input.fromDay), lte(supplierSchemeEntries.day, input.toDay));
      const entries = await tx.select({ id: supplierSchemeEntries._id, amount: supplierSchemeEntries.amount }).from(supplierSchemeEntries).where(open).for("update");
      amount = quantizeToCurrency(entries.reduce((sum, entry) => sum + entry.amount, 0), currency);
      if (!(amount > 0)) throw new ValidationError("Nothing is left to claim from this supplier in these days");
      number = await nextDocumentNumber({ kind: CLAIM_KIND, prefix: CLAIM_PREFIX, seedFrom: { column: supplierSchemeClaims.number }, tx });
      const now = new Date();
      await tx.insert(supplierSchemeClaims).values({
        _id: id,
        number,
        supplierId,
        fromDay: input.fromDay,
        toDay: input.toDay,
        amount,
        recoveredAmount: 0,
        status: "open",
        note: input.note?.trim() || null,
        createdBy: actor.userId && isValidId(actor.userId) ? actor.userId.toLowerCase() : null,
        createdByName: actor.name || null,
        requestKey,
        createdAt: now,
        updatedAt: now,
      });
      const taken = await tx
        .update(supplierSchemeEntries)
        .set({ claimId: id })
        .where(and(inArray(supplierSchemeEntries._id, entries.map((entry) => entry.id)), isNull(supplierSchemeEntries.claimId)))
        .returning({ id: supplierSchemeEntries._id });
      if (taken.length !== entries.length) throw new ConflictError("Another claim took some of these meanwhile");
    });
  } catch (error) {
    if (requestKey && isUniqueViolation(error)) {
      const [winner] = await db.select().from(supplierSchemeClaims).where(eq(supplierSchemeClaims.requestKey, requestKey)).limit(1);
      if (winner) return claimView(winner, currency);
    }
    throw error;
  }
  await auditCreate(actor.audit, "purchase", id, { kind: "supplier_scheme_claim", supplier: supplier.name, amount, fromDay: input.fromDay, toDay: input.toDay }, number);
  return claimView(await claimRow(id), currency);
}

export async function listSchemeClaims(
  query: { supplierId?: string; status?: SupplierSchemeClaimStatus | "all" | "open_any" },
  viewer: SchemeViewer,
): Promise<{ claims: Array<Omit<SchemeClaimView, "entries" | "settlements">> }> {
  await assertSchemesOn();
  assertSchemePermission(viewer, SCHEME_VIEW_PERMISSION, "see supplier scheme claims");
  const { currency } = await purchasingSettings();
  const status = query.status ?? "all";
  const rows = await db
    .select()
    .from(supplierSchemeClaims)
    .where(
      and(
        query.supplierId && isValidId(query.supplierId) ? eq(supplierSchemeClaims.supplierId, query.supplierId.toLowerCase()) : undefined,
        status === "open_any" ? inArray(supplierSchemeClaims.status, ["open", "partly_settled"]) : status !== "all" ? eq(supplierSchemeClaims.status, status) : undefined,
      ),
    )
    .orderBy(desc(supplierSchemeClaims.createdAt), desc(sql`${supplierSchemeClaims._id} collate "C"`))
    .limit(500);
  const names = new Map<string, string>();
  for (const supplierId of new Set(rows.map((row) => row.supplierId))) names.set(supplierId, (await findSupplierForPurchase(supplierId))?.name ?? "");
  return {
    claims: rows.map((row) => ({
      id: row._id,
      number: row.number,
      supplier: { id: row.supplierId, name: names.get(row.supplierId) ?? "" },
      fromDay: row.fromDay,
      toDay: row.toDay,
      amount: row.amount,
      recoveredAmount: row.recoveredAmount,
      outstanding: row.status === "cancelled" ? 0 : quantizeToCurrency(row.amount - row.recoveredAmount, currency),
      status: row.status,
      note: row.note ?? null,
      createdBy: row.createdByName ?? null,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

export async function getSchemeClaim(id: string, viewer: SchemeViewer): Promise<SchemeClaimView> {
  await assertSchemesOn();
  assertSchemePermission(viewer, SCHEME_VIEW_PERMISSION, "see supplier scheme claims");
  const { currency } = await purchasingSettings();
  return claimView(await claimRow(id), currency);
}

/** Cancels a claim nothing was recovered on: its entries are free to be claimed again. 409 otherwise. */
export async function cancelSchemeClaim(id: string, actor: SchemeActor, note?: string | null): Promise<SchemeClaimView> {
  await assertSchemesOn();
  assertSchemePermission(actor, SCHEME_CLAIM_PERMISSION, "cancel supplier scheme claims");
  const row = await claimRow(id);
  if (row.status !== "open" || row.recoveredAmount > 0) throw new ConflictError("Only a claim nothing was recovered on can be cancelled");
  await withTransaction("wholesale.scheme.claim.cancel", async (tx) => {
    const [moved] = await tx
      .update(supplierSchemeClaims)
      .set({ status: "cancelled", note: note?.trim() || row.note, updatedAt: new Date() })
      .where(and(eq(supplierSchemeClaims._id, row._id), eq(supplierSchemeClaims.status, "open"), eq(supplierSchemeClaims.recoveredAmount, 0)))
      .returning({ id: supplierSchemeClaims._id });
    if (!moved) throw new ConflictError("This claim changed meanwhile");
    await tx.update(supplierSchemeEntries).set({ claimId: null }).where(eq(supplierSchemeEntries.claimId, row._id));
  });
  await audit(actor.audit, { action: "STATUS_CHANGE", resource: "purchase", resourceId: row._id, resourceName: row.number, changes: { before: { status: row.status }, after: { status: "cancelled" }, fields: ["status"], summary: `Scheme claim ${row.number} cancelled` } });
  const { currency } = await purchasingSettings();
  return claimView(await claimRow(row._id), currency);
}

export type SchemeSettlementInput =
  | { kind: "money"; amount: number; locationId: string; accountId?: string; method?: string; reference?: string; receivedAt?: Date; note?: string; requestKey?: string | null }
  | { kind: "goods"; amount: number; locationId: string; productId: string; variantId?: string | null; qty: number; reference?: string; note?: string; requestKey?: string | null };

/**
 * Records what a supplier gave back on a claim, in part or in whole (money or goods). 400 above what is left, 409 on a
 * cancelled claim. Goods come in through a stock adjustment `found` at the branch (waiting for an approver when Settings
 * → Inventory asks for one: the settlement stands, the stock arrives when it is approved).
 */
export async function settleSchemeClaim(id: string, input: SchemeSettlementInput, actor: SchemeActor & { canViewCost?: boolean }): Promise<SchemeClaimView> {
  await assertSchemesOn();
  assertSchemePermission(actor, SCHEME_CLAIM_PERMISSION, "record what a supplier gave back");
  const { currency } = await purchasingSettings();
  const row = await claimRow(id);
  const requestKey = ownKey(actor, input.requestKey);
  if (requestKey) {
    const [existing] = await db.select({ id: supplierSchemeSettlements._id }).from(supplierSchemeSettlements).where(eq(supplierSchemeSettlements.requestKey, requestKey)).limit(1);
    if (existing) return claimView(await claimRow(row._id), currency);
  }
  if (row.status === "cancelled") throw new ConflictError("This claim was cancelled");
  if (!isValidId(input.locationId)) throw new ValidationError({ locationId: ["Choose a branch"] });
  const amount = quantizeToCurrency(Number(input.amount), currency);
  const problem = settlementProblem(row.amount, row.recoveredAmount, amount, currency);
  if (problem) throw new ValidationError({ amount: [problem] });
  const locationId = input.locationId.toLowerCase();
  const now = new Date();
  const settlementId = newId();
  let values: typeof supplierSchemeSettlements.$inferInsert;
  if (input.kind === "money") {
    const refund = await buildSupplierRefund(
      { amount, accountId: input.accountId, method: input.method, reference: input.reference, note: input.note, receivedAt: input.receivedAt },
      { available: quantizeToCurrency(row.amount - row.recoveredAmount, currency), notBefore: row.createdAt, locationId, currency, actor: { userId: actor.userId ?? "", name: actor.name, scope: actor.scope } },
    );
    values = {
      _id: settlementId,
      claimId: row._id,
      supplierId: row.supplierId,
      kind: "money",
      amount: refund.amount,
      accountId: String(refund.accountId),
      accountLocationId: refund.accountLocationId ? String(refund.accountLocationId) : null,
      method: refund.method?.slice(0, 30) ?? null,
      reference: refund.reference ?? null,
      locationId,
      at: refund.at,
      note: refund.note?.slice(0, 500) ?? null,
      byUserId: actor.userId && isValidId(actor.userId) ? actor.userId.toLowerCase() : null,
      byName: actor.name || null,
      requestKey,
      createdAt: now,
    };
  } else {
    if (!isValidId(input.productId)) throw new ValidationError({ productId: ["Choose a product"] });
    const qty = roundQty(Number(input.qty));
    if (!(qty > 0)) throw new ValidationError({ qty: ["How many came in, above 0"] });
    const adjustment = await createStockAdjustment(
      {
        locationId,
        reason: "found",
        note: `Supplier scheme goods on ${row.number}${input.reference ? ` (${input.reference})` : ""}`,
        lines: [{ productId: input.productId.toLowerCase(), variantId: input.variantId && isValidId(input.variantId) ? input.variantId.toLowerCase() : null, qtyChange: qty }],
        origin: "manual",
        requestKey: `scheme-goods:${requestKey ?? settlementId}`,
      },
      { userId: actor.userId ?? "", name: actor.name, scope: actor.scope, permissions: actor.permissions, canViewCost: actor.canViewCost ?? false, audit: actor.audit },
    );
    values = {
      _id: settlementId,
      claimId: row._id,
      supplierId: row.supplierId,
      kind: "goods",
      amount,
      productId: input.productId.toLowerCase(),
      variantId: input.variantId && isValidId(input.variantId) ? input.variantId.toLowerCase() : null,
      qty,
      locationId,
      adjustmentId: adjustment.id,
      reference: input.reference?.slice(0, 120) ?? null,
      at: now,
      note: input.note?.slice(0, 500) ?? null,
      byUserId: actor.userId && isValidId(actor.userId) ? actor.userId.toLowerCase() : null,
      byName: actor.name || null,
      requestKey,
      createdAt: now,
    };
  }
  try {
    await withTransaction("wholesale.scheme.settle", async (tx) => {
      const [locked] = await tx.select().from(supplierSchemeClaims).where(eq(supplierSchemeClaims._id, row._id)).for("update");
      if (!locked || locked.status === "cancelled") throw new ConflictError("This claim was cancelled");
      const again = settlementProblem(locked.amount, locked.recoveredAmount, values.amount, currency);
      if (again) throw new ValidationError({ amount: [again] });
      await tx.insert(supplierSchemeSettlements).values(values);
      const recovered = quantizeToCurrency(locked.recoveredAmount + values.amount, currency);
      await tx.update(supplierSchemeClaims).set({ recoveredAmount: recovered, status: claimStatusOf(locked.amount, recovered, currency), updatedAt: now }).where(eq(supplierSchemeClaims._id, row._id));
      await queueSchemePosting(tx, schemeSettlementSource(settlementId));
    });
  } catch (error) {
    if (requestKey && isUniqueViolation(error)) return claimView(await claimRow(row._id), currency);
    throw error;
  }
  await postSchemeSourcesAfterCommit([schemeSettlementSource(settlementId)]);
  await audit(actor.audit, {
    action: "PAYMENT",
    resource: "purchase",
    resourceId: row._id,
    resourceName: row.number,
    changes: { after: { kind: values.kind, amount: values.amount }, fields: ["recoveredAmount"], summary: `Recovered ${values.amount} (${values.kind}) on scheme claim ${row.number}` },
  });
  return claimView(await claimRow(row._id), currency);
}

export interface SchemeReportRow {
  schemeId: string;
  schemeName: string;
  supplierId: string;
  supplierName: string;
  status: string;
  freeQty: number;
  givenValue: number;
  accrued: number;
  claimed: number;
  recovered: number;
  outstanding: number;
  unclaimed: number;
}

/**
 * The scheme report: per scheme, what was given (free units, their value at the till), the supplier's part accrued net of
 * returns, how much of it was claimed, recovered and is still owed. A claim's recovery is shared over its schemes by
 * their part of the claim. Within a period of business days when one is given.
 */
export async function schemeReport(
  query: { supplierId?: string; fromDay?: string; toDay?: string },
  viewer: SchemeViewer,
): Promise<{ currency: string; rows: SchemeReportRow[]; totals: Omit<SchemeReportRow, "schemeId" | "schemeName" | "supplierId" | "supplierName" | "status"> }> {
  await assertSchemesOn();
  assertSchemePermission(viewer, SCHEME_VIEW_PERMISSION, "see the scheme report");
  const { currency } = await purchasingSettings();
  const entries = await db
    .select({
      schemeId: supplierSchemeEntries.schemeId,
      kind: supplierSchemeEntries.kind,
      freeQty: supplierSchemeEntries.freeQty,
      givenValue: supplierSchemeEntries.givenValue,
      amount: supplierSchemeEntries.amount,
      claimId: supplierSchemeEntries.claimId,
      claimAmount: supplierSchemeClaims.amount,
      claimRecovered: supplierSchemeClaims.recoveredAmount,
      claimStatus: supplierSchemeClaims.status,
    })
    .from(supplierSchemeEntries)
    .leftJoin(supplierSchemeClaims, eq(supplierSchemeClaims._id, supplierSchemeEntries.claimId))
    .where(
      and(
        query.supplierId && isValidId(query.supplierId) ? eq(supplierSchemeEntries.supplierId, query.supplierId.toLowerCase()) : undefined,
        query.fromDay && DAY.test(query.fromDay) ? gte(supplierSchemeEntries.day, query.fromDay) : undefined,
        query.toDay && DAY.test(query.toDay) ? lte(supplierSchemeEntries.day, query.toDay) : undefined,
      ),
    );
  const schemeIds = [...new Set(entries.map((entry) => entry.schemeId))];
  const schemes = schemeIds.length ? await db.select().from(supplierSchemes).where(inArray(supplierSchemes._id, schemeIds)).orderBy(asc(supplierSchemes.name)) : [];
  const names = new Map<string, string>();
  for (const supplierId of new Set(schemes.map((scheme) => scheme.supplierId))) names.set(supplierId, (await findSupplierForPurchase(supplierId))?.name ?? "");
  const rows: SchemeReportRow[] = schemes.map((scheme) => {
    const mine = entries.filter((entry) => entry.schemeId === scheme._id);
    const sums = { accrued: 0, reversed: 0, claimed: 0, recovered: 0, freeQty: 0, givenValue: 0 };
    for (const entry of mine) {
      if (entry.kind === "accrual") {
        sums.accrued += entry.amount;
        sums.freeQty += entry.freeQty;
        sums.givenValue += entry.givenValue;
      } else {
        sums.reversed += Math.abs(entry.amount);
        sums.freeQty -= entry.freeQty;
        sums.givenValue -= entry.givenValue;
      }
      if (entry.claimId && entry.claimStatus !== "cancelled") {
        sums.claimed += entry.amount;
        if (entry.claimAmount && entry.claimAmount > 0) sums.recovered += entry.amount * ((entry.claimRecovered ?? 0) / entry.claimAmount);
      }
    }
    return { schemeId: scheme._id, schemeName: scheme.name, supplierId: scheme.supplierId, supplierName: names.get(scheme.supplierId) ?? "", status: scheme.status, ...schemeFigures(sums, currency) };
  });
  const add = (key: keyof SchemeReportRow & ("freeQty" | "givenValue" | "accrued" | "claimed" | "recovered" | "outstanding" | "unclaimed")) =>
    key === "freeQty" ? roundQty(rows.reduce((sum, row) => sum + row.freeQty, 0)) : quantizeToCurrency(rows.reduce((sum, row) => sum + row[key], 0), currency);
  return {
    currency,
    rows,
    totals: { freeQty: add("freeQty"), givenValue: add("givenValue"), accrued: add("accrued"), claimed: add("claimed"), recovered: add("recovered"), outstanding: add("outstanding"), unclaimed: add("unclaimed") },
  };
}

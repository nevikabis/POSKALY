import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { codeImports, codes, digitalSupplierClaimCodes, digitalSupplierClaimRecoveries, digitalSupplierClaims, suppliers, type ClaimRecoveryKind, type SupplierClaimStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { isDuplicateKeyError } from "../accounting/books-db";
import { enqueueAccountingPost } from "@/lib/port-shims/jobs";
import type { LocationScope } from "../access/scope";
import { ConflictError, NotFoundError, ValidationError } from "../api/errors";
import { newId } from "../ids";
import { supplierPayableFromDocuments } from "../purchasing/supplier-ledger";
import { buildSupplierRefund } from "../purchasing/supplier-refunds";
import { assertDigitalOn, auditDigital, type DigitalActor } from "./digital-actor";
import { writeImport } from "./code-pools";
import { claimAmountOf, claimStatusOf, claimTotals, claimValuePerCode, cleanKey, cleanReason, codesRecoveryValue, round4, type ClaimTotals } from "./cost-rules";
import { businessCurrency } from "./digital-costs";
import { DIGITAL_CLAIM_RECOVERY_EVENT } from "./digital-postings";
import { assertReviewOn } from "./review-rules";

/**
 * BT T5 Digital Goods (D-762): the supplier claim ledger. Behind the type-only feature `digital.review` and `digital.claims`.
 *
 * - **Open** a claim on one batch (an import with a supplier) for its `defective` codes: each code is claimed once; the amount is
 *   the one typed or the codes' known costs added up (a code of unknown cost needs the amount typed). Status `open`.
 * - **Recover** by replacement codes (the supplier's file comes in as its own batch of the same pool, at no cost, naming the claim;
 *   each new code is worth the claim's price per code) or by money (checked and placed as purchasing's supplier refunds are,
 *   `buildSupplierRefund`: at most what is outstanding, not dated before the claim nor in the future, into a cash or bank account;
 *   the `digital_claim_recovery` journal, Dr the account / Cr cost of goods, posts after commit). Each recovery is one append-only
 *   row keyed by the caller's idempotency key; the claim's status follows: `partly_settled`, then `settled`.
 * - **Reject**: the supplier refused; the claim closes, what was not recovered is written off (it stays in cost of goods).
 * - **Reconciliation**: claimed, recovered (codes, money), outstanding and written off, by supplier, with what the business owes
 *   each supplier by its purchasing documents (`supplierPayableFromDocuments`) to set it against.
 */

export type ClaimActor = DigitalActor & { scope: LocationScope };

export interface ClaimView {
  id: string;
  supplierId: string;
  supplierName: string | null;
  importId: string;
  batchRef: string | null;
  status: SupplierClaimStatus;
  codesClaimed: number;
  codesRecovered: number;
  amount: number;
  recoveredAmount: number;
  outstanding: number;
  valuePerCode: number;
  currency: string;
  note: string | null;
  rejectReason: string | null;
  createdAt: string;
  closedAt: string | null;
  version: number;
  codes: Array<{ id: string; mask: string; unitCost: number | null; defectReason: string | null }>;
  recoveries: Array<{ id: string; kind: ClaimRecoveryKind; amount: number; codes: number; importId: string | null; accountId: string | null; method: string | null; reference: string | null; note: string | null; receivedAt: string; posted: boolean }>;
}

const NOTE_MAX = 500;
const noteOf = (value: string | null | undefined) => {
  const text = (value ?? "").trim();
  return text ? text.slice(0, NOTE_MAX) : null;
};

async function assertClaimsOn(): Promise<void> {
  await assertDigitalOn();
  await assertReviewOn();
}

export async function readClaim(id: string, executor: Executor = getDb()): Promise<ClaimView> {
  const [row] = await executor
    .select({ claim: digitalSupplierClaims, supplierName: suppliers.name, batchRef: codeImports.batchRef })
    .from(digitalSupplierClaims)
    .leftJoin(suppliers, eq(suppliers._id, digitalSupplierClaims.supplierId))
    .leftJoin(codeImports, eq(codeImports._id, digitalSupplierClaims.importId))
    .where(eq(digitalSupplierClaims._id, id))
    .limit(1);
  if (!row) throw new NotFoundError("Supplier claim");
  const claimed = await executor
    .select({ id: codes._id, mask: codes.mask, unitCost: digitalSupplierClaimCodes.unitCost, defectReason: codes.defectReason })
    .from(digitalSupplierClaimCodes)
    .innerJoin(codes, eq(codes._id, digitalSupplierClaimCodes.codeId))
    .where(eq(digitalSupplierClaimCodes.claimId, id))
    .orderBy(asc(codes._id));
  const recoveries = await executor.select().from(digitalSupplierClaimRecoveries).where(eq(digitalSupplierClaimRecoveries.claimId, id)).orderBy(asc(digitalSupplierClaimRecoveries.createdAt));
  const claim = row.claim;
  const amount = Number(claim.amount);
  const recovered = Number(claim.recoveredAmount);
  return {
    id: claim._id,
    supplierId: claim.supplierId,
    supplierName: row.supplierName ?? null,
    importId: claim.importId,
    batchRef: row.batchRef ?? null,
    status: claim.status,
    codesClaimed: claim.codesClaimed,
    codesRecovered: claim.codesRecovered,
    amount,
    recoveredAmount: recovered,
    outstanding: claim.status === "rejected" ? 0 : Math.max(0, round4(amount - recovered)),
    valuePerCode: claimValuePerCode(amount, claim.codesClaimed),
    currency: await businessCurrency(),
    note: claim.note,
    rejectReason: claim.rejectReason,
    createdAt: claim.createdAt.toISOString(),
    closedAt: claim.closedAt?.toISOString() ?? null,
    version: claim.version,
    codes: claimed.map((code) => ({ id: code.id, mask: code.mask, unitCost: code.unitCost === null ? null : Number(code.unitCost), defectReason: code.defectReason })),
    recoveries: recoveries.map((recovery) => ({
      id: recovery._id,
      kind: recovery.kind,
      amount: Number(recovery.amount),
      codes: recovery.codes,
      importId: recovery.importId,
      accountId: recovery.accountId,
      method: recovery.method,
      reference: recovery.reference,
      note: recovery.note,
      receivedAt: recovery.receivedAt.toISOString(),
      posted: recovery.postedAt !== null,
    })),
  };
}

/** One claim, behind the plan and the type-only feature. */
export async function getClaim(id: string): Promise<ClaimView> {
  await assertClaimsOn();
  return readClaim(id);
}

export async function listClaims(filter: { status?: SupplierClaimStatus; supplierId?: string } = {}): Promise<ClaimView[]> {
  await assertClaimsOn();
  const rows = await getDb()
    .select({ id: digitalSupplierClaims._id })
    .from(digitalSupplierClaims)
    .where(and(filter.status ? eq(digitalSupplierClaims.status, filter.status) : undefined, filter.supplierId ? eq(digitalSupplierClaims.supplierId, filter.supplierId) : undefined))
    .orderBy(desc(digitalSupplierClaims.createdAt))
    .limit(200);
  const views: ClaimView[] = [];
  for (const row of rows) views.push(await readClaim(row.id));
  return views;
}

/** Opens a claim on one batch for its defective codes. */
export async function openClaim(input: { importId: string; codeIds: string[]; amount?: number | null; note?: string | null; idempotencyKey?: string | null }, actor: DigitalActor): Promise<ClaimView> {
  await assertClaimsOn();
  const ids = [...new Set(input.codeIds.map((id) => id.toLowerCase()))];
  if (ids.length === 0) throw new ValidationError({ codeIds: ["Choose the defective codes to claim"] });
  const key = input.idempotencyKey ? cleanKey(input.idempotencyKey) : null;
  if (input.idempotencyKey && !key) throw new ValidationError({ idempotencyKey: ["Send a key of 8 to 80 letters, digits or :_.-"] });
  if (key) {
    const [earlier] = await getDb().select({ id: digitalSupplierClaims._id }).from(digitalSupplierClaims).where(eq(digitalSupplierClaims.idempotencyKey, key)).limit(1);
    if (earlier) return readClaim(earlier.id);
  }
  try {
    return await withTransaction("digital.claims.open", async (tx) => {
      const [batch] = await tx.select().from(codeImports).where(eq(codeImports._id, input.importId)).limit(1);
      if (!batch) throw new NotFoundError("Batch");
      if (!batch.supplierId) throw new ValidationError({ importId: ["This batch has no supplier to claim from"] });
      const rows = await tx.select().from(codes).where(inArray(codes._id, ids)).for("update");
      if (rows.length !== ids.length) throw new NotFoundError("Code");
      const wrong = rows.find((row) => row.importId !== batch._id || row.status !== "defective");
      if (wrong) throw new ConflictError(`Code ${wrong.mask} is not a defective code of this batch`, { digitalRefusal: "not_defective" });
      const taken = await tx.select({ codeId: digitalSupplierClaimCodes.codeId }).from(digitalSupplierClaimCodes).where(inArray(digitalSupplierClaimCodes.codeId, ids)).limit(1);
      if (taken.length > 0) throw new ConflictError("A code is already on another claim", { digitalRefusal: "already_claimed" });
      const amount = claimAmountOf(input.amount ?? null, rows.map((row) => (row.unitCost === null ? null : Number(row.unitCost))));
      if (amount === null) throw new ValidationError({ amount: ["A code's cost is unknown: enter the amount to claim"] });
      const id = newId();
      await tx.insert(digitalSupplierClaims).values({ _id: id, supplierId: batch.supplierId, importId: batch._id, status: "open", codesClaimed: rows.length, amount, note: noteOf(input.note), idempotencyKey: key, createdBy: actor.userId });
      await tx.insert(digitalSupplierClaimCodes).values(rows.map((row) => ({ claimId: id, codeId: row._id, unitCost: row.unitCost })));
      await auditDigital(actor, "CREATE", "codeImport", batch._id, batch.batchRef ?? "Batch", `Claimed ${rows.length} defective code(s) from the supplier: ${amount}`, { tx, after: { claimId: id, codes: rows.length, amount } });
      return readClaim(id, tx);
    });
  } catch (error) {
    if (key && isDuplicateKeyError(error)) {
      const [raced] = await getDb().select({ id: digitalSupplierClaims._id }).from(digitalSupplierClaims).where(eq(digitalSupplierClaims.idempotencyKey, key)).limit(1);
      if (raced) return readClaim(raced.id);
    }
    throw error;
  }
}

export type RecoveryInput =
  | { kind: "codes"; text: string; fileName?: string | null; batchRef?: string | null; idempotencyKey: string }
  | { kind: "money"; amount: number; locationId: string; accountId?: string | null; method?: string | null; reference?: string | null; note?: string | null; receivedAt?: Date | null; idempotencyKey: string };

/** Records what the supplier gave back on a claim: replacement codes, or money. One row per key; the claim's status follows. */
export async function recordClaimRecovery(claimId: string, input: RecoveryInput, actor: ClaimActor, now: Date = new Date()): Promise<ClaimView> {
  await assertClaimsOn();
  const key = cleanKey(input.idempotencyKey);
  if (!key) throw new ValidationError({ idempotencyKey: ["Send a key of 8 to 80 letters, digits or :_.-"] });
  const earlierOf = async (executor: Executor) => (await executor.select({ id: digitalSupplierClaimRecoveries._id }).from(digitalSupplierClaimRecoveries).where(and(eq(digitalSupplierClaimRecoveries.claimId, claimId), eq(digitalSupplierClaimRecoveries.idempotencyKey, key))).limit(1))[0];
  if (await earlierOf(getDb())) return readClaim(claimId);
  const currency = await businessCurrency();
  try {
    return await withTransaction("digital.claims.recover", async (tx) => {
      const [claim] = await tx.select().from(digitalSupplierClaims).where(eq(digitalSupplierClaims._id, claimId)).limit(1).for("update");
      if (!claim) throw new NotFoundError("Supplier claim");
      if (await earlierOf(tx)) return readClaim(claimId, tx);
      if (claim.status === "settled" || claim.status === "rejected") throw new ConflictError("This claim is closed", { digitalRefusal: "claim_closed" });
      const amount = Number(claim.amount);
      const recovered = Number(claim.recoveredAmount);
      const outstanding = Math.max(0, round4(amount - recovered));
      const id = newId();
      let value = 0;
      let codesBack = 0;
      if (input.kind === "codes") {
        const [batch] = await tx.select({ poolId: codeImports.poolId, batchRef: codeImports.batchRef }).from(codeImports).where(eq(codeImports._id, claim.importId)).limit(1);
        if (!batch) throw new NotFoundError("Batch");
        const written = await writeImport(
          tx,
          batch.poolId,
          { text: input.text, fileName: input.fileName ?? null, batchRef: input.batchRef?.trim() || `Claim ${claim._id.slice(-6)}${batch.batchRef ? ` (${batch.batchRef})` : ""}`, cost: { supplierId: claim.supplierId, currency, unitCost: 0, exchangeRate: 1, codeCost: 0 }, claimId: claim._id },
          actor,
          now,
        );
        if (written.added === 0) throw new ValidationError({ text: ["No new codes in the file (each was already in a pool, or the file is empty)"] });
        codesBack = written.added;
        value = codesRecoveryValue({ amount, codesClaimed: claim.codesClaimed, recoveredAmount: recovered }, codesBack);
        await tx.insert(digitalSupplierClaimRecoveries).values({ _id: id, claimId, kind: "codes", amount: value, codes: codesBack, importId: written.importId, receivedAt: now, idempotencyKey: key, postedAt: now, createdBy: actor.userId });
      } else {
        const refund = await buildSupplierRefund(
          { amount: input.amount, ...(input.receivedAt ? { receivedAt: input.receivedAt } : {}), ...(input.method ? { method: input.method } : {}), ...(input.accountId ? { accountId: input.accountId } : {}), ...(input.reference ? { reference: input.reference } : {}), ...(input.note ? { note: input.note } : {}) },
          { available: outstanding, notBefore: claim.createdAt, locationId: input.locationId, currency, actor: { userId: actor.userId ?? "", name: actor.name ?? "", scope: actor.scope }, key },
        );
        value = refund.amount;
        await tx.insert(digitalSupplierClaimRecoveries).values({
          _id: id,
          claimId,
          kind: "money",
          amount: refund.amount,
          accountId: String(refund.accountId),
          accountLocationId: refund.accountLocationId ? String(refund.accountLocationId) : null,
          locationId: input.locationId,
          method: refund.method ?? null,
          reference: refund.reference ?? null,
          note: noteOf(refund.note),
          receivedAt: refund.at,
          idempotencyKey: key,
          createdBy: actor.userId,
        });
        await enqueueAccountingPost(tx, DIGITAL_CLAIM_RECOVERY_EVENT, id);
      }
      const nextRecovered = round4(recovered + value);
      const status = claimStatusOf({ amount, recovered: nextRecovered });
      await tx
        .update(digitalSupplierClaims)
        .set({ recoveredAmount: nextRecovered, codesRecovered: claim.codesRecovered + codesBack, status, version: claim.version + 1, ...(status === "settled" ? { closedAt: now, closedBy: actor.userId } : {}), updatedAt: now })
        .where(eq(digitalSupplierClaims._id, claimId));
      await auditDigital(actor, "UPDATE", "codeImport", claim.importId, "Supplier claim", input.kind === "codes" ? `The supplier sent ${codesBack} replacement code(s) on a claim (${value})` : `The supplier paid back ${value} on a claim`, {
        tx,
        before: { status: claim.status, recovered },
        after: { status, recovered: nextRecovered },
      });
      return readClaim(claimId, tx);
    });
  } catch (error) {
    if (isDuplicateKeyError(error) && (await earlierOf(getDb()))) return readClaim(claimId);
    throw error;
  }
}

/** The supplier refused the claim: it closes; what was not recovered stays a loss. */
export async function rejectClaim(claimId: string, input: { reason: string }, actor: DigitalActor, now: Date = new Date()): Promise<ClaimView> {
  await assertClaimsOn();
  const reason = cleanReason(input.reason);
  if (!reason) throw new ValidationError({ reason: ["Say why the supplier refused it"] });
  return withTransaction("digital.claims.reject", async (tx) => {
    const [claim] = await tx.select().from(digitalSupplierClaims).where(eq(digitalSupplierClaims._id, claimId)).limit(1).for("update");
    if (!claim) throw new NotFoundError("Supplier claim");
    if (claim.status === "settled" || claim.status === "rejected") throw new ConflictError("This claim is closed", { digitalRefusal: "claim_closed" });
    await tx.update(digitalSupplierClaims).set({ status: "rejected", rejectReason: reason, closedAt: now, closedBy: actor.userId, version: claim.version + 1, updatedAt: now }).where(eq(digitalSupplierClaims._id, claimId));
    await auditDigital(actor, "UPDATE", "codeImport", claim.importId, "Supplier claim", `The supplier rejected a claim: ${reason}`, { tx, before: { status: claim.status }, after: { status: "rejected" } });
    return readClaim(claimId, tx);
  });
}

export interface ReconciliationRow extends ClaimTotals {
  supplierId: string;
  supplierName: string | null;
  /** What the business owes the supplier by its purchasing documents (below zero: the supplier holds the business's money). */
  payable: number;
}

/** Claimed, recovered, outstanding and written off: in all and by supplier. */
export async function claimReconciliation(): Promise<{ currency: string; totals: ClaimTotals; suppliers: ReconciliationRow[] }> {
  await assertClaimsOn();
  const db = getDb();
  const claims = await db.select({ claim: digitalSupplierClaims, supplierName: suppliers.name }).from(digitalSupplierClaims).leftJoin(suppliers, eq(suppliers._id, digitalSupplierClaims.supplierId)).orderBy(asc(digitalSupplierClaims.createdAt));
  const recoveries = claims.length
    ? await db.select({ claimId: digitalSupplierClaimRecoveries.claimId, kind: digitalSupplierClaimRecoveries.kind, amount: digitalSupplierClaimRecoveries.amount }).from(digitalSupplierClaimRecoveries).where(inArray(digitalSupplierClaimRecoveries.claimId, claims.map((row) => row.claim._id)))
    : [];
  const shaped = claims.map(({ claim, supplierName }) => ({
    supplierId: claim.supplierId,
    supplierName: supplierName ?? null,
    status: claim.status,
    amount: Number(claim.amount),
    recoveredAmount: Number(claim.recoveredAmount),
    recoveries: recoveries.filter((row) => row.claimId === claim._id).map((row) => ({ kind: row.kind, amount: Number(row.amount) })),
  }));
  const bySupplier = new Map<string, typeof shaped>();
  for (const claim of shaped) bySupplier.set(claim.supplierId, [...(bySupplier.get(claim.supplierId) ?? []), claim]);
  const rows: ReconciliationRow[] = [];
  for (const [supplierId, list] of bySupplier) {
    rows.push({ supplierId, supplierName: list[0]!.supplierName, payable: await supplierPayableFromDocuments(supplierId), ...claimTotals(list) });
  }
  rows.sort((a, b) => b.outstanding - a.outstanding || (a.supplierName ?? "").localeCompare(b.supplierName ?? ""));
  return { currency: await businessCurrency(), totals: claimTotals(shaped), suppliers: rows };
}

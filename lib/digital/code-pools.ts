import { and, asc, count, desc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { codeImports, codePools, codes, digitalItems, products, users as staff, customers, sales, suppliers, POOL_NAME_MAX, type CodeStatus } from "@/lib/pg/schema";
import { requireTenantId } from "@/lib/port-shims/tenancy";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "../api/errors";
import { newId } from "../ids";
import { openTenantSecret, sealTenantSecret } from "@/lib/port-shims/tenant-secrets";
import { assertDigitalOn, auditDigital, type DigitalActor } from "./digital-actor";
import { codeHash, isLowPool, maskCode, MAX_IMPORT_CODES, parseCodeFile } from "./digital-rules";
import { batchCostOf, type BatchCost, type BatchCostInput } from "./cost-rules";
import { businessCurrency } from "./digital-costs";

/**
 * CG3 W3-T7 (G9.1; DG3, DG4, F9 steps 2 and 6): the sealed code pools.
 *
 * - **Sealed on write.** A code is sealed (`sealTenantSecret`, name `code:<id>`) the moment it is read from the supplier's file;
 *   a list returns `mask` and never the code. The only places a code is opened are the delivery (`takeCode`, then `openCode`
 *   from the fulfilment job) and the log's resend.
 * - **Taken once.** `takeCode` locks one available, unexpired row (`for update skip locked`, soonest expiry first) and marks it
 *   `held` in the caller's transaction: two sales at once get two codes, never the same one. A code that has been `revoked` or
 *   `void` is never available again.
 * - **Low pool.** After a take the pool's available count is compared with its alert; the first time it falls to it a notice
 *   goes out (the caller sends it after commit), and the mark clears when an import lifts the pool above the alert.
 * - **Cost** (BT T4, D-762). An import names its supplier, currency and unit cost (one entry per batch, `cost-rules.ts`); every
 *   code keeps the batch's cost in the business currency from then on, and `takeCode` hands it to the sale. A batch from before
 *   T4 has none: its codes stay unknown (null), never 0.
 */

const SECRET_VERSION = 1;
const secretName = (codeId: string) => `code:${codeId}`;

export interface PoolView {
  id: string;
  name: string;
  lowAlertAt: number;
  available: number;
  held: number;
  sold: number;
  revoked: number;
  voided: number;
  soldThirtyDays: number;
  expiringThirtyDays: number;
  lastImportAt: string | null;
  isLow: boolean;
  usedBy: Array<{ productId: string; name: string }>;
}

export interface CodeRow {
  id: string;
  mask: string;
  status: CodeStatus;
  expiresOn: string | null;
  saleId: string | null;
  saleNumber: string | null;
  customerId: string | null;
  customerName: string | null;
  importId: string | null;
  batchRef: string | null;
  /** BT T4 (D-762): the code's cost in the business currency; null: unknown. */
  unitCost: number | null;
  /** BT T5 (D-762): why it was reported defective. */
  defectReason: string | null;
}

const DAY_MS = 86_400_000;
const today = (now: Date) => now.toISOString().slice(0, 10);
const inDays = (now: Date, days: number) => new Date(now.getTime() + days * DAY_MS).toISOString().slice(0, 10);

async function counts(executor: Executor, poolIds: string[], now: Date) {
  if (poolIds.length === 0) return new Map<string, Record<string, number>>();
  const since = new Date(now.getTime() - 30 * DAY_MS);
  const rows = await executor
    .select({
      poolId: codes.poolId,
      available: sql<number>`count(*) filter (where ${codes.status} = 'available' and (${codes.expiresOn} is null or ${codes.expiresOn} >= ${today(now)}))::int`,
      held: sql<number>`count(*) filter (where ${codes.status} = 'held')::int`,
      sold: sql<number>`count(*) filter (where ${codes.status} = 'sold')::int`,
      revoked: sql<number>`count(*) filter (where ${codes.status} = 'revoked')::int`,
      voided: sql<number>`count(*) filter (where ${codes.status} = 'void')::int`,
      soldThirty: sql<number>`count(*) filter (where ${codes.soldAt} >= ${since})::int`,
      expiring: sql<number>`count(*) filter (where ${codes.status} = 'available' and ${codes.expiresOn} between ${today(now)} and ${inDays(now, 30)})::int`,
    })
    .from(codes)
    .where(inArray(codes.poolId, poolIds))
    .groupBy(codes.poolId);
  return new Map(rows.map((row) => [row.poolId, row as unknown as Record<string, number>]));
}

async function viewsOf(executor: Executor, pools: Array<typeof codePools.$inferSelect>, now: Date): Promise<PoolView[]> {
  const ids = pools.map((pool) => pool._id);
  const byPool = await counts(executor, ids, now);
  const imports = ids.length
    ? await executor.select({ poolId: codeImports.poolId, last: sql<Date | null>`max(${codeImports.createdAt})` }).from(codeImports).where(inArray(codeImports.poolId, ids)).groupBy(codeImports.poolId)
    : [];
  const used = ids.length
    ? await executor.select({ poolId: digitalItems.poolId, productId: digitalItems.productId, name: products.name }).from(digitalItems).innerJoin(products, eq(products._id, digitalItems.productId)).where(inArray(digitalItems.poolId, ids))
    : [];
  return pools.map((pool) => {
    const c = byPool.get(pool._id) ?? {};
    const available = Number(c.available ?? 0);
    const last = imports.find((row) => row.poolId === pool._id)?.last ?? null;
    return {
      id: pool._id,
      name: pool.name,
      lowAlertAt: pool.lowAlertAt,
      available,
      held: Number(c.held ?? 0),
      sold: Number(c.sold ?? 0),
      revoked: Number(c.revoked ?? 0),
      voided: Number(c.voided ?? 0),
      soldThirtyDays: Number(c.soldThirty ?? 0),
      expiringThirtyDays: Number(c.expiring ?? 0),
      lastImportAt: last ? new Date(last).toISOString() : null,
      isLow: isLowPool(available, pool.lowAlertAt),
      usedBy: used.filter((row) => row.poolId === pool._id).map((row) => ({ productId: row.productId, name: row.name })),
    };
  });
}

export async function listPools(now: Date = new Date()): Promise<PoolView[]> {
  const db = getDb();
  const pools = await db.select().from(codePools).where(eq(codePools.isActive, true)).orderBy(asc(codePools.name));
  return viewsOf(db, pools, now);
}

export async function readPool(id: string, now: Date = new Date(), executor: Executor = getDb()): Promise<PoolView> {
  const [pool] = await executor.select().from(codePools).where(eq(codePools._id, id)).limit(1);
  if (!pool) throw new NotFoundError("Code pool");
  return (await viewsOf(executor, [pool], now))[0]!;
}

function cleanName(name: string): string {
  const value = name.trim();
  if (!value) throw new ValidationError({ name: ["A pool needs a name"] });
  if (value.length > POOL_NAME_MAX) throw new ValidationError({ name: [`At most ${POOL_NAME_MAX} characters`] });
  return value;
}

async function assertNameFree(tx: Executor, name: string, exceptId?: string): Promise<void> {
  const [clash] = await tx.select({ id: codePools._id }).from(codePools).where(sql`lower(${codePools.name}) = lower(${name})`).limit(1);
  if (clash && clash.id !== exceptId) throw new ConflictError("A pool with this name exists", { digitalRefusal: "pool_name_taken" });
}

export async function createPool(input: { name: string; lowAlertAt?: number }, actor: DigitalActor): Promise<PoolView> {
  await assertDigitalOn();
  const name = cleanName(input.name);
  return withTransaction("digital.pool.create", async (tx) => {
    await assertNameFree(tx, name);
    const [row] = await tx.insert(codePools).values({ name, lowAlertAt: input.lowAlertAt ?? 20, createdBy: actor.userId }).returning();
    await auditDigital(actor, "CREATE", "codePool", row!._id, name, `Pool ${name} made`, { tx });
    return readPool(row!._id, new Date(), tx);
  });
}

export async function updatePool(id: string, input: { name?: string; lowAlertAt?: number }, actor: DigitalActor): Promise<PoolView> {
  await assertDigitalOn();
  return withTransaction("digital.pool.update", async (tx) => {
    const [pool] = await tx.select().from(codePools).where(eq(codePools._id, id)).limit(1).for("update");
    if (!pool) throw new NotFoundError("Code pool");
    const name = input.name === undefined ? pool.name : cleanName(input.name);
    if (name !== pool.name) await assertNameFree(tx, name, id);
    const lowAlertAt = input.lowAlertAt ?? pool.lowAlertAt;
    await tx.update(codePools).set({ name, lowAlertAt, updatedAt: new Date() }).where(eq(codePools._id, id));
    await auditDigital(actor, "UPDATE", "codePool", id, name, `Pool ${name} saved`, { tx, before: { name: pool.name, lowAlertAt: pool.lowAlertAt }, after: { name, lowAlertAt } });
    return readPool(id, new Date(), tx);
  });
}

// ── Codes ──────────────────────────────────────────────────────────────────────────────────────────────────────

export async function listCodes(poolId: string, filter: { status?: CodeStatus; page: number; limit: number }): Promise<{ items: CodeRow[]; total: number; statusCounts: Record<CodeStatus, number> }> {
  const db = getDb();
  const where = and(eq(codes.poolId, poolId), filter.status ? eq(codes.status, filter.status) : undefined);
  const [{ total } = { total: 0 }] = await db.select({ total: count() }).from(codes).where(where);
  const rows = await db
    .select({ code: codes, saleNumber: sales.number, customerName: customers.name, batchRef: codeImports.batchRef })
    .from(codes)
    .leftJoin(sales, eq(sales._id, codes.saleId))
    .leftJoin(customers, eq(customers._id, codes.customerId))
    .leftJoin(codeImports, eq(codeImports._id, codes.importId))
    .where(where)
    .orderBy(desc(codes.createdAt), asc(codes._id))
    .limit(filter.limit)
    .offset((filter.page - 1) * filter.limit);
  const grouped = await db.select({ status: codes.status, n: count() }).from(codes).where(eq(codes.poolId, poolId)).groupBy(codes.status);
  const statusCounts: Record<CodeStatus, number> = { available: 0, held: 0, sold: 0, revoked: 0, void: 0, defective: 0 };
  for (const row of grouped) statusCounts[row.status] = row.n;
  return {
    total,
    statusCounts,
    items: rows.map(({ code, saleNumber, customerName, batchRef }) => ({
      id: code._id,
      mask: code.mask,
      status: code.status,
      expiresOn: code.expiresOn,
      saleId: code.saleId,
      saleNumber: saleNumber ?? null,
      customerId: code.customerId,
      customerName: customerName ?? null,
      importId: code.importId,
      batchRef: batchRef ?? null,
      unitCost: code.unitCost === null ? null : Number(code.unitCost),
      defectReason: code.defectReason,
    })),
  };
}

export async function listImports(poolId: string) {
  const rows = await getDb()
    .select({ row: codeImports, by: staff.name, supplierName: suppliers.name })
    .from(codeImports)
    .leftJoin(staff, eq(staff.id, codeImports.createdBy))
    .leftJoin(suppliers, eq(suppliers._id, codeImports.supplierId))
    .where(eq(codeImports.poolId, poolId))
    .orderBy(desc(codeImports.createdAt))
    .limit(200);
  return rows.map(({ row, by, supplierName }) => ({
    id: row._id,
    at: row.createdAt.toISOString(),
    fileName: row.fileName,
    batchRef: row.batchRef,
    added: row.added,
    skipped: row.skipped,
    byName: by ?? null,
    // BT T4 (D-762): the batch's supplier and cost (null: unknown, a batch from before T4); BT T5: the claim it recovered.
    supplierId: row.supplierId,
    supplierName: supplierName ?? null,
    currency: row.currency,
    unitCost: row.unitCost === null ? null : Number(row.unitCost),
    exchangeRate: row.exchangeRate === null ? null : Number(row.exchangeRate),
    claimId: row.claimId,
  }));
}

export interface ImportPreview {
  found: number;
  duplicatesInFile: number;
  alreadyInPool: number;
  toAdd: number;
  sample: string[];
  errors: Array<{ line: number; message: string }>;
}

export interface ImportResult extends ImportPreview {
  importId: string | null;
  added: number;
}

const CHUNK = 500;

async function knownHashes(executor: Executor, hashes: string[]): Promise<Set<string>> {
  const known = new Set<string>();
  for (let start = 0; start < hashes.length; start += CHUNK) {
    const rows = await executor.select({ hash: codes.codeHash }).from(codes).where(inArray(codes.codeHash, hashes.slice(start, start + CHUNK)));
    for (const row of rows) known.add(row.hash);
  }
  return known;
}

export interface ImportInput extends BatchCostInput {
  text: string;
  fileName?: string | null;
  batchRef?: string | null;
  dryRun?: boolean;
}

/** BT T4 (D-762): the business currency and the batch's cost settled (a supplier named must exist). */
async function settleBatchCost(executor: Executor, input: BatchCostInput): Promise<BatchCost> {
  const { cost, problems } = batchCostOf(input, await businessCurrency());
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  if (cost.supplierId) {
    const [supplier] = await executor.select({ id: suppliers._id }).from(suppliers).where(eq(suppliers._id, cost.supplierId)).limit(1);
    if (!supplier) throw new ValidationError({ supplierId: ["Choose a supplier"] });
  }
  return cost;
}

/**
 * DG4: reads a supplier's file and, unless `dryRun`, seals and stores what is new. Duplicates (inside the file, or already in any
 * pool) are skipped and counted; bad lines are listed and block nothing else. Everything is one transaction: a failure adds
 * nothing. A dry run answers the counts and the first five codes masked. BT T4 (D-762): the batch's supplier, currency and unit
 * cost go with it (one entry per batch); none: the codes' cost is unknown.
 */
export async function importCodes(poolId: string, input: ImportInput, actor: DigitalActor, now: Date = new Date()): Promise<ImportResult> {
  await assertDigitalOn();
  const parsed = parseCodeFile(input.text);
  if (parsed.rows.length > MAX_IMPORT_CODES) throw new ValidationError({ file: [`At most ${MAX_IMPORT_CODES} codes in one file`] });
  if (input.dryRun) {
    const tenantId = requireTenantId();
    const hashes = parsed.rows.map((row) => codeHash(row.code, tenantId));
    const db = getDb();
    const [pool] = await db.select({ id: codePools._id }).from(codePools).where(eq(codePools._id, poolId)).limit(1);
    if (!pool) throw new NotFoundError("Code pool");
    await settleBatchCost(db, input);
    const known = await knownHashes(db, hashes);
    const fresh = parsed.rows.filter((_, index) => !known.has(hashes[index]!));
    return { importId: null, added: 0, found: parsed.rows.length + parsed.duplicatesInFile, duplicatesInFile: parsed.duplicatesInFile, alreadyInPool: parsed.rows.length - fresh.length, toAdd: fresh.length, sample: fresh.slice(0, 5).map((row) => maskCode(row.code)), errors: parsed.errors };
  }
  return withTransaction("digital.codes.import", async (tx) => writeImport(tx, poolId, { text: input.text, fileName: input.fileName ?? null, batchRef: input.batchRef ?? null, cost: await settleBatchCost(tx, input), claimId: null }, actor, now));
}

/**
 * The import's writes, in the caller's transaction (an import, or BT T5's replacement codes a supplier sent on a claim, which come
 * in as their own batch at no cost and name the claim).
 */
export async function writeImport(
  tx: Tx,
  poolId: string,
  input: { text: string; fileName: string | null; batchRef: string | null; cost: BatchCost; claimId: string | null },
  actor: DigitalActor,
  now: Date,
): Promise<ImportResult> {
  const parsed = parseCodeFile(input.text);
  if (parsed.rows.length > MAX_IMPORT_CODES) throw new ValidationError({ file: [`At most ${MAX_IMPORT_CODES} codes in one file`] });
  const tenantId = requireTenantId();
  const hashes = parsed.rows.map((row) => codeHash(row.code, tenantId));
  const [pool] = await tx.select({ id: codePools._id, name: codePools.name, lowAlertAt: codePools.lowAlertAt }).from(codePools).where(eq(codePools._id, poolId)).limit(1).for("update");
  if (!pool) throw new NotFoundError("Code pool");
  const known = await knownHashes(tx, hashes);
  const fresh = parsed.rows.filter((_, index) => !known.has(hashes[index]!));
  const alreadyInPool = parsed.rows.length - fresh.length;
  const importId = newId();
  await tx.insert(codeImports).values({
    _id: importId,
    poolId,
    fileName: input.fileName?.slice(0, 200) ?? null,
    batchRef: input.batchRef?.trim().slice(0, 80) || null,
    added: fresh.length,
    skipped: alreadyInPool + parsed.duplicatesInFile,
    supplierId: input.cost.supplierId,
    currency: input.cost.currency,
    unitCost: input.cost.unitCost,
    exchangeRate: input.cost.exchangeRate,
    claimId: input.claimId,
    createdBy: actor.userId,
  });
  for (let start = 0; start < fresh.length; start += CHUNK) {
    const values = fresh.slice(start, start + CHUNK).map((row) => {
      const id = newId();
      const sealed = sealTenantSecret(row.code, { tenantId, name: secretName(id), version: SECRET_VERSION });
      return { _id: id, poolId, importId, status: "available" as const, ...sealed, codeHash: codeHash(row.code, tenantId), mask: maskCode(row.code), expiresOn: row.expiresOn, unitCost: input.cost.codeCost };
    });
    // A concurrent import of the same code loses on the unique hash and is counted as skipped by the check below.
    await tx.insert(codes).values(values).onConflictDoNothing();
  }
  const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(codes).where(and(eq(codes.importId, importId)));
  if (n !== fresh.length) await tx.update(codeImports).set({ added: n, skipped: alreadyInPool + parsed.duplicatesInFile + (fresh.length - n) }).where(eq(codeImports._id, importId));
  const view = await readPool(poolId, now, tx);
  if (!view.isLow) await tx.update(codePools).set({ lowAlertedAt: null }).where(eq(codePools._id, poolId));
  await auditDigital(actor, "CREATE", "codeImport", importId, pool.name, `${n} codes imported into ${pool.name}`, {
    tx,
    after: { added: n, skipped: alreadyInPool + parsed.duplicatesInFile, supplierId: input.cost.supplierId, currency: input.cost.currency, unitCost: input.cost.unitCost, ...(input.claimId ? { claimId: input.claimId } : {}) },
  });
  return { importId, added: n, found: parsed.rows.length + parsed.duplicatesInFile, duplicatesInFile: parsed.duplicatesInFile, alreadyInPool, toAdd: fresh.length, sample: fresh.slice(0, 5).map((row) => maskCode(row.code)), errors: parsed.errors };
}

/** DG3 bulk "Void": only codes still available can be voided (a sold code is revoked by its refund, never by hand). */
export async function voidCodes(poolId: string, ids: string[], actor: DigitalActor): Promise<{ voided: number }> {
  await assertDigitalOn();
  if (ids.length === 0) return { voided: 0 };
  return withTransaction("digital.codes.void", async (tx) => {
    const rows = await tx
      .update(codes)
      .set({ status: "void", voidedAt: new Date(), voidedBy: actor.userId, updatedAt: new Date() })
      .where(and(eq(codes.poolId, poolId), inArray(codes._id, ids), eq(codes.status, "available")))
      .returning({ id: codes._id });
    if (rows.length > 0) await auditDigital(actor, "UPDATE", "codePool", poolId, "Code pool", `${rows.length} codes voided`, { tx });
    return { voided: rows.length };
  });
}

// ── Taking and opening (the fulfilment's) ───────────────────────────────────────────────────────────────────────

export interface TakenCode {
  codeId: string;
  code: string;
  mask: string;
  /** Set when this take brought the pool to its alert for the first time (the caller notifies after commit). */
  lowNotice: { poolId: string; name: string; left: number } | null;
  /** BT T4 (D-762): the code's cost in the business currency (its batch's); null: unknown. */
  unitCost: number | null;
}

/** Opens a sealed code. Only the delivery and the log's resend call this. */
export function openCode(row: { _id: string; keyId: string; ciphertext: string; iv: string; tag: string }): string {
  return openTenantSecret({ keyId: row.keyId, ciphertext: row.ciphertext, iv: row.iv, tag: row.tag }, { tenantId: requireTenantId(), name: secretName(row._id), version: SECRET_VERSION }).value;
}

/**
 * F9 step 2: takes one available code of the pool for the delivery `fulfilmentId`, in the caller's transaction. The row is
 * locked with `skip locked`, so concurrent sales take different codes; none left answers null (the delivery waits and retries).
 */
export async function takeCode(tx: Tx, poolId: string, claim: { fulfilmentId: string; saleId: string; saleLineId: string; customerId: string | null }, now: Date = new Date()): Promise<TakenCode | null> {
  const [row] = await tx
    .select()
    .from(codes)
    .where(and(eq(codes.poolId, poolId), eq(codes.status, "available"), or(isNull(codes.expiresOn), gte(codes.expiresOn, today(now)))))
    .orderBy(sql`${codes.expiresOn} asc nulls last`, asc(codes._id))
    .limit(1)
    .for("update", { skipLocked: true });
  if (!row) return null;
  await tx.update(codes).set({ status: "held", fulfilmentId: claim.fulfilmentId, saleId: claim.saleId, saleLineId: claim.saleLineId, customerId: claim.customerId, heldAt: now, updatedAt: now }).where(eq(codes._id, row._id));
  const [pool] = await tx.select().from(codePools).where(eq(codePools._id, poolId)).limit(1).for("update");
  let lowNotice: TakenCode["lowNotice"] = null;
  if (pool && !pool.lowAlertedAt) {
    const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(codes).where(and(eq(codes.poolId, poolId), eq(codes.status, "available"), or(isNull(codes.expiresOn), gte(codes.expiresOn, today(now)))));
    if (isLowPool(n, pool.lowAlertAt)) {
      await tx.update(codePools).set({ lowAlertedAt: now }).where(eq(codePools._id, poolId));
      lowNotice = { poolId, name: pool.name, left: n };
    }
  }
  return { codeId: row._id, code: openCode(row), mask: row.mask, lowNotice, unitCost: row.unitCost === null ? null : Number(row.unitCost) };
}

/** The code reaches the customer: `held` becomes `sold`. */
export async function markCodeSold(tx: Executor, codeId: string, now: Date): Promise<void> {
  await tx.update(codes).set({ status: "sold", soldAt: now, updatedAt: now }).where(and(eq(codes._id, codeId), eq(codes.status, "held")));
}

/** A refund: the code is `revoked` and never reused. A code still held (never delivered) is also revoked, not freed. */
export async function revokeCode(tx: Executor, codeId: string, now: Date): Promise<boolean> {
  const rows = await tx.update(codes).set({ status: "revoked", revokedAt: now, updatedAt: now }).where(and(eq(codes._id, codeId), inArray(codes.status, ["held", "sold"]))).returning({ id: codes._id });
  return rows.length > 0;
}

/** An unused hold (a delivery that could not finish before it was given up) goes back to the pool. */
export async function releaseHeldCode(tx: Executor, codeId: string): Promise<void> {
  await tx.update(codes).set({ status: "available", fulfilmentId: null, saleId: null, saleLineId: null, customerId: null, heldAt: null, updatedAt: new Date() }).where(and(eq(codes._id, codeId), eq(codes.status, "held")));
}


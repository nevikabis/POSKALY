import { and, asc, desc, eq, ilike, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { coreChargeRules, coreDepositEvents, coreDeposits, products, registerSessions, saleLines, sales, vehicleLineLinks, type CoreDepositEventKind } from "@/lib/pg/schema";
import { TENDER_KINDS } from "@/lib/settings/sections/tenders";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation, canAccessRegister } from "@/lib/access/scope";
import { enqueueAccountingPost } from "@/lib/port-shims/jobs";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { newId } from "@/lib/ids";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { addDays, clean, daysBetween, failIf, idOrNotFound, problemsBag, requireAny, requireBranch, shopToday, textOrNull, type AutoPartsViewer } from "@/lib/auto-parts/auto-parts-access";
import { readAutoPartsSettings } from "@/lib/auto-parts/auto-parts-settings";
import { CORE_DEPOSIT_EVENT } from "./core-deposit-postings";

/**
 * BT P Auto Parts (D-777): core deposits. A part sold with a core (a battery, an alternator, a brake shoe set: the old part
 * is worth something to the supplier) carries a rule (`core_charge_rules`: the deposit per unit and the days to bring the
 * old part back, the shop's default 30). After the sale the till charges the deposit by the tender the customer chose
 * (`chargeCoreDeposits`): one `core_deposits` row per sale line, a liability due back by the sale's day + the days. The
 * deposit is NOT on the sale (it is not revenue): its own ledger row `charge` posts Dr tender / Cr core deposits held.
 *
 * - The old part comes back (`returnCore`): its units' share is refunded (`refund`: Dr held / Cr tender), by the way it was
 *   taken unless the counter says otherwise; all units back: `returned`.
 * - The deadline passes (`forfeitDueCoreDeposits`, the daily auto parts run): what is left is kept (`forfeit`: Dr held /
 *   Cr core deposits kept); the counter may also forfeit early when the customer keeps the old part.
 * - The outstanding list (`findCoreDeposits`): what is still held, by due day, overdue first.
 *
 * Every write takes the deposit's row lock; each event posts once through the accounting job enqueued in the same
 * transaction (`core_deposit:<event>`), with the daily sweep as its recovery. A retry of a charge answers the deposits
 * already made (one per sale line). Rows are never deleted.
 */

export const CHARGE_CORES = ["pos.access", "sales.create"] as const;
export const SETTLE_CORES = ["pos.return", "sales.edit"] as const;
export const READ_CORES = ["sales.view", "pos.access"] as const;
export const EDIT_RULES = ["products.edit"] as const;

const round4 = (value: number) => Math.round(value * 10000) / 10000;

export interface CoreRuleView {
  productId: string;
  productName: string;
  amount: number | null;
  returnDays: number | null;
  active: boolean;
}

export async function readCoreRule(productId: string, viewer: AutoPartsViewer): Promise<CoreRuleView> {
  requireAny(viewer, ["products.view", "pos.access"]);
  const id = idOrNotFound(productId, "Product not found");
  const [product] = await db.select({ id: products._id, name: products.name }).from(products).where(eq(products._id, id)).limit(1);
  if (!product) throw new NotFoundError("Product not found");
  const [rule] = await db.select().from(coreChargeRules).where(eq(coreChargeRules.productId, id)).limit(1);
  return { productId: product.id, productName: product.name, amount: rule ? Number(rule.amount) : null, returnDays: rule?.returnDays ?? null, active: rule?.status === "active" };
}

/** Save a product's core rule (`amount` null or `active` false: the part is sold without a core from now on). */
export async function saveCoreRule(productId: string, input: { amount: number | null; returnDays?: number | null; active?: boolean }, viewer: AutoPartsViewer): Promise<CoreRuleView> {
  requireAny(viewer, EDIT_RULES);
  const id = idOrNotFound(productId, "Product not found");
  const [product] = await db.select({ id: products._id, kind: products.kind }).from(products).where(eq(products._id, id)).limit(1);
  if (!product) throw new NotFoundError("Product not found");
  const off = input.amount === null || input.active === false;
  const { problems, add } = problemsBag();
  if (!off && (typeof input.amount !== "number" || !Number.isFinite(input.amount) || input.amount <= 0 || input.amount > 1e12)) add("amount", "An amount above 0");
  if (input.returnDays !== undefined && input.returnDays !== null && (!Number.isInteger(input.returnDays) || input.returnDays < 1 || input.returnDays > 365)) add("returnDays", "1 to 365 days");
  if (!off && product.kind !== "stock") add("amount", "Only a stock item has a core");
  failIf(problems);
  const [existing] = await db.select().from(coreChargeRules).where(eq(coreChargeRules.productId, id)).limit(1);
  if (off) {
    if (existing) await db.update(coreChargeRules).set({ status: "archived", updatedAt: new Date() }).where(eq(coreChargeRules._id, existing._id));
    return readCoreRule(id, viewer);
  }
  const returnDays = input.returnDays ?? existing?.returnDays ?? (await readAutoPartsSettings()).coreReturnDays;
  const values = { amount: round4(input.amount!), returnDays, status: "active" as const, updatedAt: new Date() };
  await db
    .insert(coreChargeRules)
    .values({ _id: newId(), productId: id, ...values })
    .onConflictDoUpdate({ target: [coreChargeRules.productId], set: values });
  return readCoreRule(id, viewer);
}

/** Every active rule (the till's list: which items carry a deposit, and how much). */
export async function activeCoreRules(viewer: AutoPartsViewer): Promise<Array<{ productId: string; amount: number; returnDays: number }>> {
  requireAny(viewer, ["products.view", "pos.access"]);
  const rows = await db.select().from(coreChargeRules).where(eq(coreChargeRules.status, "active"));
  return rows.map((row) => ({ productId: row.productId, amount: Number(row.amount), returnDays: row.returnDays }));
}

export interface CoreDepositView {
  id: string;
  saleId: string;
  saleNumber: string;
  saleLineId: string;
  productId: string;
  itemName: string;
  customer: { id: string | null; name: string | null };
  customerVehicleId: string | null;
  locationId: string;
  qty: number;
  unitAmount: number;
  amount: number;
  method: string;
  dueOn: string;
  status: "outstanding" | "returned" | "forfeited" | "void";
  returnedQty: number;
  refundedAmount: number;
  forfeitedAmount: number;
  /** Still held: amount less refunded and forfeited. */
  heldAmount: number;
  /** Days to the due day (negative: overdue); null once settled. */
  daysLeft: number | null;
  settledAt: string | null;
  createdAt: string;
}

function depositView(row: typeof coreDeposits.$inferSelect, today: string): CoreDepositView {
  const held = round4(Number(row.amount) - Number(row.refundedAmount) - Number(row.forfeitedAmount));
  return {
    id: row._id,
    saleId: row.saleId,
    saleNumber: row.saleNumber,
    saleLineId: row.saleLineId,
    productId: row.productId,
    itemName: row.itemName,
    customer: { id: row.customerId ?? null, name: row.customerName ?? null },
    customerVehicleId: row.customerVehicleId ?? null,
    locationId: row.locationId,
    qty: Number(row.qty),
    unitAmount: Number(row.unitAmount),
    amount: Number(row.amount),
    method: row.method,
    dueOn: row.dueOn,
    status: row.status,
    returnedQty: Number(row.returnedQty),
    refundedAmount: Number(row.refundedAmount),
    forfeitedAmount: Number(row.forfeitedAmount),
    heldAmount: held,
    daysLeft: row.status === "outstanding" ? daysBetween(today, row.dueOn) : null,
    settledAt: row.settledAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

const isTender = (method: unknown): method is string => typeof method === "string" && (TENDER_KINDS as readonly string[]).includes(method) && !["store_credit", "gift_card", "trade_in", "credit", "installment", "loyalty", "paymate", "foreign_cash"].includes(method);

async function lockDrawer(tx: Tx, sessionId: string | null | undefined, locationId: string, viewer: AutoPartsViewer) {
  if (!sessionId) return;
  const id = idOrNotFound(sessionId, "Drawer not found");
  const [drawer] = await tx.select({ registerId: registerSessions.registerId, locationId: registerSessions.locationId, status: registerSessions.status })
    .from(registerSessions).where(eq(registerSessions._id, id)).for("update").limit(1);
  if (!drawer || drawer.locationId !== locationId || drawer.status !== "open" || !canAccessRegister(viewer.scope, drawer.registerId)) {
    throw new ValidationError({ registerSessionId: ["Choose an open drawer at this branch"] });
  }
  // Bump the locked row so a concurrent repeatable-read close retries with the event visible.
  await tx.update(registerSessions).set({ updatedAt: new Date() }).where(eq(registerSessions._id, id));
}

async function addEvent(tx: Tx, deposit: { _id: string; locationId: string }, kind: CoreDepositEventKind, values: { qty: number; amount: number; method: string | null; registerSessionId?: string | null; note?: string | null }, actorId: string | null) {
  const id = newId();
  await tx.insert(coreDepositEvents).values({
    _id: id,
    depositId: deposit._id,
    kind,
    qty: values.qty,
    amount: values.amount,
    method: values.method,
    locationId: deposit.locationId,
    registerSessionId: values.registerSessionId ?? null,
    actorId,
    note: textOrNull(values.note),
  });
  await enqueueAccountingPost(tx, CORE_DEPOSIT_EVENT, id);
  return id;
}

export interface ChargeInput {
  /** The tender the deposit is taken by (cash, card, bkash, …). */
  method: string;
  registerSessionId?: string | null;
  /** Lines to charge (a part of a line's units: `qty`); absent: every line of an item with an active rule. */
  lines?: Array<{ saleLineId: string; qty?: number }>;
}

/** Charge the deposits of a sale's parts with a core. Once per sale line: a retry answers the deposits already made (`charged` 0). */
export async function chargeCoreDeposits(saleId: string, input: ChargeInput, viewer: AutoPartsViewer): Promise<{ deposits: CoreDepositView[]; charged: number; total: number }> {
  requireAny(viewer, CHARGE_CORES);
  if (!isTender(input.method)) throw new ValidationError({ method: ["A way to pay the deposit: cash, card, mobile money, …"] });
  const id = idOrNotFound(saleId, "Sale not found");
  const settings = await getSettingsLean();
  const timeZone = resolveTimeZone(settings.general?.timezone);
  const today = businessDay(new Date(), timeZone);
  const result = await withTransaction("autoParts.cores.charge", async (tx) => {
    const [sale] = await tx.select().from(sales).where(eq(sales._id, id)).for("update").limit(1);
    if (!sale) throw new NotFoundError("Sale not found");
    requireBranch(viewer, sale.locationId);
    if (sale.status === "voided") throw new ValidationError({ saleId: ["The sale is voided"] });
    const lines = await tx.select().from(saleLines).where(eq(saleLines.saleId, sale._id));
    const productIds = [...new Set(lines.map((line) => line.productId).filter((value): value is string => Boolean(value)))];
    const rules = productIds.length ? await tx.select().from(coreChargeRules).where(and(inArray(coreChargeRules.productId, productIds), eq(coreChargeRules.status, "active"))) : [];
    const ruleOf = new Map(rules.map((rule) => [rule.productId, rule]));
    const asked = input.lines?.length ? new Map(input.lines.map((line) => [String(line.saleLineId).toLowerCase(), line.qty])) : null;
    const { problems, add } = problemsBag();
    const targets = lines.filter((line) => {
      if (asked && !asked.has(line._id)) return false;
      if (!line.productId || !ruleOf.has(line.productId)) {
        if (asked) add("lines", `${line.name} has no core deposit`);
        return false;
      }
      return true;
    });
    if (asked) for (const lineId of asked.keys()) if (!lines.some((line) => line._id === lineId)) add("lines", "A line is not on this sale");
    failIf(problems);
    const existing = targets.length ? await tx.select().from(coreDeposits).where(inArray(coreDeposits.saleLineId, targets.map((line) => line._id))) : [];
    const done = new Set(existing.map((row) => row.saleLineId));
    if (targets.some((line) => !done.has(line._id))) await lockDrawer(tx, input.registerSessionId, sale.locationId, viewer);
    const vehicleLinks = targets.length
      ? await tx.select({ lineId: vehicleLineLinks.lineId, vehicleId: vehicleLineLinks.customerVehicleId }).from(vehicleLineLinks).where(and(eq(vehicleLineLinks.docKind, "sale"), inArray(vehicleLineLinks.lineId, targets.map((line) => line._id))))
      : [];
    const vehicleOf = new Map(vehicleLinks.map((link) => [link.lineId, link.vehicleId ?? null]));
    const saleDay = businessDay(sale.soldAt, timeZone);
    let charged = 0;
    for (const line of targets) {
      if (done.has(line._id)) continue;
      const rule = ruleOf.get(line.productId!)!;
      const lineQty = Number(line.qty);
      const qty = asked?.get(line._id) ?? lineQty;
      if (!(qty > 0) || qty > lineQty) throw new ValidationError({ lines: [`${line.name}: 1 to ${lineQty} units`] });
      const amount = round4(qty * Number(rule.amount));
      const depositId = newId();
      const inserted = await tx
        .insert(coreDeposits)
        .values({
          _id: depositId,
          saleId: sale._id,
          saleNumber: sale.number,
          saleLineId: line._id,
          productId: line.productId!,
          itemName: line.name,
          customerId: sale.customerId ?? null,
          customerName: sale.customerName ?? null,
          customerVehicleId: vehicleOf.get(line._id) ?? null,
          locationId: sale.locationId,
          qty,
          unitAmount: Number(rule.amount),
          amount,
          method: input.method,
          dueOn: addDays(saleDay, rule.returnDays),
          createdBy: viewer.userId,
        })
        .onConflictDoNothing({ target: [coreDeposits.saleLineId] })
        .returning({ id: coreDeposits._id, locationId: coreDeposits.locationId });
      if (inserted.length === 0) continue;
      await addEvent(tx, { _id: depositId, locationId: sale.locationId }, "charge", { qty, amount, method: input.method, registerSessionId: input.registerSessionId ?? null }, viewer.userId);
      charged += 1;
    }
    const rows = targets.length ? await tx.select().from(coreDeposits).where(inArray(coreDeposits.saleLineId, targets.map((line) => line._id))).orderBy(asc(coreDeposits.createdAt)) : [];
    return { rows, charged };
  });
  const deposits = result.rows.map((row) => depositView(row, today));
  return { deposits, charged: result.charged, total: round4(deposits.reduce((sum, row) => sum + row.amount, 0)) };
}

async function lockedDeposit(tx: Tx, id: string, viewer: AutoPartsViewer) {
  const [row] = await tx.select().from(coreDeposits).where(eq(coreDeposits._id, idOrNotFound(id, "Core deposit not found"))).for("update").limit(1);
  if (!row || !canAccessLocation(viewer.scope, row.locationId)) throw new NotFoundError("Core deposit not found");
  return row;
}

/** The old part came back: refund its units' share (all units back: `returned`). */
export async function returnCore(id: string, input: { qty: number; method?: string | null; registerSessionId?: string | null; note?: string | null }, viewer: AutoPartsViewer): Promise<CoreDepositView> {
  requireAny(viewer, SETTLE_CORES);
  if (input.method !== undefined && input.method !== null && !isTender(input.method)) throw new ValidationError({ method: ["A way to refund: cash, card, mobile money, …"] });
  const today = await shopToday();
  const row = await withTransaction("autoParts.cores.return", async (tx) => {
    const deposit = await lockedDeposit(tx, id, viewer);
    if (deposit.status !== "outstanding") throw new ValidationError({ status: [deposit.status === "forfeited" ? "The deadline passed: the deposit was kept" : "This deposit is settled"] });
    const left = Number(deposit.qty) - Number(deposit.returnedQty);
    if (!(typeof input.qty === "number" && input.qty > 0 && input.qty <= left)) throw new ValidationError({ qty: [`1 to ${left} units`] });
    const allBack = input.qty === left;
    const held = round4(Number(deposit.amount) - Number(deposit.refundedAmount) - Number(deposit.forfeitedAmount));
    const amount = allBack ? held : Math.min(held, round4(input.qty * Number(deposit.unitAmount)));
    const method = input.method ?? deposit.method;
    if (amount > 0) {
      await lockDrawer(tx, input.registerSessionId, deposit.locationId, viewer);
      await addEvent(tx, deposit, "refund", { qty: input.qty, amount, method, registerSessionId: input.registerSessionId ?? null, note: input.note ?? null }, viewer.userId);
    }
    const [updated] = await tx
      .update(coreDeposits)
      .set({
        returnedQty: Number(deposit.returnedQty) + input.qty,
        refundedAmount: round4(Number(deposit.refundedAmount) + amount),
        status: allBack ? "returned" : "outstanding",
        settledAt: allBack ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(eq(coreDeposits._id, deposit._id))
      .returning();
    return updated!;
  });
  return depositView(row, today);
}

async function forfeitIn(tx: Tx, deposit: typeof coreDeposits.$inferSelect, actorId: string | null, note: string | null) {
  const held = round4(Number(deposit.amount) - Number(deposit.refundedAmount) - Number(deposit.forfeitedAmount));
  if (held > 0) await addEvent(tx, deposit, "forfeit", { qty: Number(deposit.qty) - Number(deposit.returnedQty), amount: held, method: null, note }, actorId);
  const [updated] = await tx
    .update(coreDeposits)
    .set({ forfeitedAmount: round4(Number(deposit.forfeitedAmount) + held), status: "forfeited", settledAt: new Date(), updatedAt: new Date() })
    .where(eq(coreDeposits._id, deposit._id))
    .returning();
  return updated!;
}

/** The customer keeps the old part: what is left of the deposit is kept now. */
export async function forfeitCoreDeposit(id: string, input: { note?: string | null }, viewer: AutoPartsViewer): Promise<CoreDepositView> {
  requireAny(viewer, SETTLE_CORES);
  const today = await shopToday();
  const row = await withTransaction("autoParts.cores.forfeit", async (tx) => {
    const deposit = await lockedDeposit(tx, id, viewer);
    if (deposit.status !== "outstanding") throw new ValidationError({ status: ["This deposit is settled"] });
    return forfeitIn(tx, deposit, viewer.userId, clean(input.note) || "Kept at the counter");
  });
  return depositView(row, today);
}

/** The daily run: every deposit still outstanding after its due day is forfeited (each in its own transaction). */
export async function forfeitDueCoreDeposits(today: string, limit = 500): Promise<number> {
  const due = await db.select({ id: coreDeposits._id }).from(coreDeposits).where(and(eq(coreDeposits.status, "outstanding"), lt(coreDeposits.dueOn, today))).orderBy(asc(coreDeposits.dueOn)).limit(limit);
  let forfeited = 0;
  for (const { id } of due) {
    const done = await withTransaction("autoParts.cores.forfeitDue", async (tx) => {
      const [deposit] = await tx.select().from(coreDeposits).where(eq(coreDeposits._id, id)).for("update").limit(1);
      if (!deposit || deposit.status !== "outstanding" || !(deposit.dueOn < today)) return false;
      await forfeitIn(tx, deposit, null, `Not returned by ${deposit.dueOn}`);
      return true;
    });
    if (done) forfeited += 1;
  }
  return forfeited;
}

export interface CoreDepositQuery {
  status?: "outstanding" | "returned" | "forfeited" | "all";
  overdue?: boolean;
  customerId?: string;
  saleId?: string;
  q?: string;
  limit?: number;
}

/** The outstanding list (and the settled ones on request), overdue first. Another branch's deposits are not listed. */
export async function findCoreDeposits(query: CoreDepositQuery, viewer: AutoPartsViewer): Promise<{ deposits: CoreDepositView[]; heldTotal: number; overdue: number }> {
  requireAny(viewer, READ_CORES);
  const today = await shopToday();
  const where: SQL[] = [];
  const status = query.status ?? "outstanding";
  if (status !== "all") where.push(eq(coreDeposits.status, status));
  if (query.overdue) where.push(lt(coreDeposits.dueOn, today));
  if (query.customerId) where.push(eq(coreDeposits.customerId, idOrNotFound(query.customerId, "Customer not found")));
  if (query.saleId) where.push(eq(coreDeposits.saleId, idOrNotFound(query.saleId, "Sale not found")));
  if (viewer.scope.locationIds !== null) where.push(viewer.scope.locationIds.length ? inArray(coreDeposits.locationId, [...viewer.scope.locationIds]) : sql`false`);
  const q = clean(query.q);
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, (char) => `\\${char}`)}%`;
    where.push(or(ilike(coreDeposits.saleNumber, like), ilike(coreDeposits.itemName, like), ilike(coreDeposits.customerName, like)) as SQL);
  }
  const rows = await db
    .select()
    .from(coreDeposits)
    .where(where.length ? and(...where) : undefined)
    .orderBy(status === "outstanding" ? asc(coreDeposits.dueOn) : desc(coreDeposits.createdAt))
    .limit(Math.min(Math.max(query.limit ?? 200, 1), 1000));
  const deposits = rows.map((row) => depositView(row, today));
  return {
    deposits,
    heldTotal: round4(deposits.filter((row) => row.status === "outstanding").reduce((sum, row) => sum + row.heldAmount, 0)),
    overdue: deposits.filter((row) => row.status === "outstanding" && (row.daysLeft ?? 0) < 0).length,
  };
}

/** A deposit's ledger rows (charge, refunds, forfeit), oldest first. */
export async function coreDepositEventsOf(id: string, viewer: AutoPartsViewer) {
  requireAny(viewer, READ_CORES);
  const [deposit] = await db.select({ id: coreDeposits._id, locationId: coreDeposits.locationId }).from(coreDeposits).where(eq(coreDeposits._id, idOrNotFound(id, "Core deposit not found"))).limit(1);
  if (!deposit || !canAccessLocation(viewer.scope, deposit.locationId)) throw new NotFoundError("Core deposit not found");
  const rows = await db.select().from(coreDepositEvents).where(eq(coreDepositEvents.depositId, deposit.id)).orderBy(asc(coreDepositEvents.createdAt));
  return rows.map((row) => ({ id: row._id, kind: row.kind, qty: Number(row.qty), amount: Number(row.amount), method: row.method ?? null, note: row.note ?? null, posted: row.postedAt !== null, at: row.createdAt.toISOString() }));
}

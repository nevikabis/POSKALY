import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { ctrEvents, ctrEventSessions, ctrProductionLines, ctrProductionRuns, locations } from "@/lib/pg/schema";
import { inStockTransaction, withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { isUniqueViolation } from "@/lib/access/pg-helpers";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { postStockAdjustmentSafely } from "@/lib/accounting/post-events";
import { audit } from "@/lib/audit";
import { isValidId, newId } from "@/lib/ids";
import { recordAppliedAdjustment } from "@/lib/inventory/adjustments";
import type { StockLedgerResult } from "@/lib/inventory/stock-ledger";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { addProjectCostOnceInTx } from "../../projects/project-costs-once";
import { readIngredientItems, recipeItemKey } from "@/lib/recipes/recipe-catalog";
import type { CateringActor } from "../catering-actor";
import { setEventStatusInTx } from "../events/event-status";
import { assertBranch, assertMayPlan, assertMayRead, assertProductionAvailable, idOrNotFound, mayPlan, PRODUCTION_AUDIT_RESOURCE } from "./production-access";
import { sessionPlan } from "./production-plan";

/**
 * BT Catering C3 (D-807; docs/business-types/19-catering.md §২ row 11, §৫ "কাঁচামাল", §৯.5): a session's production run.
 *
 *   planned ──issue──▶ issued ──return / close──▶ closed
 *      └──void (by hand, or the session cancelled or moved: release.ts)──▶ void
 *
 * - Made from the session's plan (production-plan.ts: menu lines × guests × portion + the buffer), at the event's branch
 *   unless another is named; at most one run that is not void per session (a second make answers the first). The planned
 *   quantities may be changed, or made again from the plan, while it is planned.
 * - Issue: the ingredients leave stock once, through the single stock writer, as one applied stock adjustment (`internal_use`,
 *   source `catering_production` this run), in the run's own transaction (the stock transaction, retried on contention). The
 *   request's idempotency key is the run's `issue_key`: a retry with it answers the run as it is; another key on an issued
 *   run is 409. Too little stock refuses (409) unless the shop sells below zero, as any adjustment. The journal posts after the
 *   commit: Dr catering_food_cost / Cr inventory (postings.ts `stockAdjustmentJournal`, Q5). The event moves from confirmed to
 *   in production (events/event-status.ts).
 * - Return and close: what came back unused goes back in as one gain adjustment (`found`, the same source) against the run;
 *   then the run's net material cost (issued less returned, at the costs the writer took them at) is written to the event's
 *   project once (`addProjectCostOnceInTx`, source `catering_production` and the run). A run closes once.
 * - Void: a planned run only (an issued run's stock left: it stays and is closed).
 */

export const PRODUCTION_SOURCE_KIND = "catering_production" as const;
const MAX_RUN_LINES = 200;
const MAX_QTY = 1_000_000_000;

type RunRow = typeof ctrProductionRuns.$inferSelect;
type LineRow = typeof ctrProductionLines.$inferSelect;

export interface ProductionRunView {
  id: string;
  eventId: string;
  eventNumber: string;
  sessionId: string;
  sessionName: string;
  serveDate: string;
  location: { id: string; name: string };
  status: RunRow["status"];
  guests: number;
  bufferPercent: number;
  issuedCost: number;
  returnedCost: number;
  netCost: number;
  issueAdjustmentId: string | null;
  returnAdjustmentId: string | null;
  note: string | null;
  issuedAt: string | null;
  closedAt: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  lines: Array<{
    id: string;
    productId: string;
    variantId: string | null;
    name: string;
    unitSymbol: string;
    plannedQty: number;
    issuedQty: number;
    returnedQty: number;
    usedQty: number;
    unitCost: number | null;
  }>;
  can: { change: boolean; issue: boolean; close: boolean; void: boolean };
  createdAt: string;
}

const iso = (value: Date | null | undefined) => (value ? value.toISOString() : null);
const num = (value: unknown) => (value === null || value === undefined ? 0 : Number(value));

async function viewOf(run: RunRow, actor: CateringActor, executor: Executor = db): Promise<ProductionRunView> {
  const [lines, [header]] = [
    await executor.select().from(ctrProductionLines).where(eq(ctrProductionLines.runId, run._id)).orderBy(asc(ctrProductionLines.position)),
    await executor
      .select({ eventNumber: ctrEvents.number, sessionName: ctrEventSessions.name, serveDate: ctrEventSessions.serveDate, locationName: locations.name })
      .from(ctrEventSessions)
      .innerJoin(ctrEvents, eq(ctrEvents._id, ctrEventSessions.eventId))
      .leftJoin(locations, eq(locations._id, run.locationId))
      .where(eq(ctrEventSessions._id, run.sessionId))
      .limit(1),
  ];
  const may = mayPlan(actor);
  const issuedCost = num(run.issuedCost);
  const returnedCost = num(run.returnedCost);
  return {
    id: run._id,
    eventId: run.eventId,
    eventNumber: header?.eventNumber ?? "",
    sessionId: run.sessionId,
    sessionName: header?.sessionName ?? "",
    serveDate: header ? String(header.serveDate) : "",
    location: { id: run.locationId, name: header?.locationName ?? "" },
    status: run.status,
    guests: run.guests,
    bufferPercent: num(run.bufferPercent),
    issuedCost,
    returnedCost,
    netCost: Math.round((issuedCost - returnedCost) * 10_000) / 10_000,
    issueAdjustmentId: run.issueAdjustmentId ?? null,
    returnAdjustmentId: run.returnAdjustmentId ?? null,
    note: run.note ?? null,
    issuedAt: iso(run.issuedAt),
    closedAt: iso(run.closedAt),
    voidedAt: iso(run.voidedAt),
    voidReason: run.voidReason ?? null,
    lines: lines.map((line: LineRow) => ({
      id: line._id,
      productId: line.productId,
      variantId: line.variantId ?? null,
      name: line.name,
      unitSymbol: line.unitSymbol,
      plannedQty: num(line.plannedQty),
      issuedQty: num(line.issuedQty),
      returnedQty: num(line.returnedQty),
      usedQty: roundQuantity(num(line.issuedQty) - num(line.returnedQty)),
      unitCost: line.unitCost === null || line.unitCost === undefined ? null : Number(line.unitCost),
    })),
    can: { change: may && run.status === "planned", issue: may && run.status === "planned", close: may && run.status === "issued", void: may && run.status === "planned" },
    createdAt: run.createdAt.toISOString(),
  };
}

async function runRow(id: string, executor: Executor = db): Promise<RunRow> {
  const [row] = await executor.select().from(ctrProductionRuns).where(eq(ctrProductionRuns._id, idOrNotFound(id, "Production run"))).limit(1);
  if (!row) throw new NotFoundError("Production run");
  return row;
}

async function lockRun(tx: Tx, id: string, actor: CateringActor): Promise<RunRow> {
  const [row] = await tx.select().from(ctrProductionRuns).where(eq(ctrProductionRuns._id, idOrNotFound(id, "Production run"))).for("update").limit(1);
  if (!row) throw new NotFoundError("Production run");
  assertBranch(actor, row.locationId, "Production run");
  return row;
}

/** A run with its lines; another branch's is 404. */
export async function readProductionRun(id: string, actor: CateringActor): Promise<ProductionRunView> {
  await assertProductionAvailable();
  assertMayRead(actor);
  const run = await runRow(id);
  assertBranch(actor, run.locationId, "Production run");
  return viewOf(run, actor);
}

/** The runs of an event, or of a branch's day, newest first (a short list: an event's sessions, a day's). */
export async function listProductionRuns(query: { eventId?: string | null; locationId?: string | null; day?: string | null; status?: string | null }, actor: CateringActor): Promise<ProductionRunView[]> {
  await assertProductionAvailable();
  assertMayRead(actor);
  const where = [];
  if (query.eventId) where.push(eq(ctrProductionRuns.eventId, idOrNotFound(query.eventId, "Event")));
  if (query.locationId) {
    const locationId = idOrNotFound(query.locationId, "Branch");
    assertBranch(actor, locationId, "Branch");
    where.push(eq(ctrProductionRuns.locationId, locationId));
  } else if (actor.scope.locationIds !== null) {
    if (actor.scope.locationIds.length === 0) return [];
    where.push(inArray(ctrProductionRuns.locationId, [...actor.scope.locationIds]));
  }
  if (query.status && ["planned", "issued", "closed", "void"].includes(query.status)) where.push(eq(ctrProductionRuns.status, query.status as RunRow["status"]));
  if (query.day) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(query.day)) throw new ValidationError({ day: ["A day as YYYY-MM-DD"] });
    where.push(sql`${ctrProductionRuns.sessionId} in (select ${ctrEventSessions._id} from ${ctrEventSessions} where ${ctrEventSessions.serveDate} = ${query.day})`);
  }
  const rows = await db
    .select()
    .from(ctrProductionRuns)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(ctrProductionRuns.createdAt))
    .limit(200);
  const views: ProductionRunView[] = [];
  for (const row of rows) if (actor.scope.locationIds === null || actor.scope.locationIds.includes(row.locationId)) views.push(await viewOf(row, actor));
  return views;
}

function planLines(plan: Awaited<ReturnType<typeof sessionPlan>>) {
  return plan.ingredients.slice(0, MAX_RUN_LINES).map((entry, position) => ({
    position,
    productId: entry.productId,
    variantId: entry.variantId,
    name: entry.name.slice(0, 200),
    unitSymbol: entry.unitSymbol.slice(0, 20),
    plannedQty: roundQuantity(entry.qty),
  }));
}

const ownKey = (actor: CateringActor, key: string | null | undefined) => {
  const trimmed = key?.trim();
  return trimmed ? `${actor.operator.id}:${trimmed}`.slice(0, 200) : null;
};

/**
 * Makes a session's run from its plan (201), at the event's branch unless `locationId` names another the person works at.
 * The session's run that is not void answers instead (as does a replay of the same key). 409 for a cancelled session, an
 * event not confirmed (or in production), or a plan with no ingredients (no dish has a recipe).
 */
export async function createProductionRun(
  input: { sessionId: string; locationId?: string | null; note?: string | null; requestKey?: string | null },
  actor: CateringActor,
): Promise<{ run: ProductionRunView; replayed: boolean }> {
  await assertProductionAvailable();
  assertMayPlan(actor);
  const plan = await sessionPlan(input.sessionId, actor);
  if (plan.sessionStatus === "cancelled") throw new ConflictError("The session is cancelled");
  if (plan.eventStatus !== "confirmed" && plan.eventStatus !== "in_production") throw new ConflictError(`Event ${plan.eventNumber} is ${plan.eventStatus}: production is planned for a confirmed event`);
  const locationId = input.locationId ? idOrNotFound(input.locationId, "Branch") : plan.locationId;
  assertBranch(actor, locationId, "Branch");
  const requestKey = ownKey(actor, input.requestKey);
  if (requestKey) {
    const [existing] = await db.select().from(ctrProductionRuns).where(eq(ctrProductionRuns.requestKey, requestKey)).limit(1);
    if (existing) return { run: await viewOf(existing, actor), replayed: true };
  }
  const [current] = await db.select().from(ctrProductionRuns).where(and(eq(ctrProductionRuns.sessionId, plan.sessionId), ne(ctrProductionRuns.status, "void"))).limit(1);
  if (current) return { run: await viewOf(current, actor), replayed: true };
  const lines = planLines(plan);
  if (lines.length === 0) throw new ConflictError("Nothing to cook from: none of the session's dishes has a recipe with stock ingredients");
  const id = newId();
  try {
    await withTransaction("catering.production.create", async (tx) => {
      const now = new Date();
      await tx.insert(ctrProductionRuns).values({
        _id: id,
        eventId: plan.eventId,
        sessionId: plan.sessionId,
        locationId,
        status: "planned",
        requestKey,
        bufferPercent: plan.bufferPercent,
        guests: plan.guests,
        note: input.note?.trim().slice(0, 500) || null,
        createdBy: isValidId(actor.operator.id) ? actor.operator.id.toLowerCase() : null,
        createdAt: now,
        updatedAt: now,
      });
      await tx.insert(ctrProductionLines).values(lines.map((line) => ({ _id: newId(), runId: id, ...line, createdAt: now, updatedAt: now })));
      await audit(
        actor.audit,
        { action: "CREATE", resource: PRODUCTION_AUDIT_RESOURCE, resourceId: id, resourceName: `${plan.eventNumber} · ${plan.sessionName}`, changes: { after: { status: "planned", lines: lines.length, guests: plan.guests, bufferPercent: plan.bufferPercent } } },
        { tx },
      );
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const [winner] = await db.select().from(ctrProductionRuns).where(and(eq(ctrProductionRuns.sessionId, plan.sessionId), ne(ctrProductionRuns.status, "void"))).limit(1);
      if (winner) return { run: await viewOf(winner, actor), replayed: true };
    }
    throw error;
  }
  return { run: await viewOf(await runRow(id), actor), replayed: false };
}

type QtyLine = { productId: string; variantId?: string | null; qty: number };

function cleanLines(lines: readonly QtyLine[], field: string, allowZero: boolean): Map<string, { productId: string; variantId: string | null; qty: number }> {
  if (lines.length > MAX_RUN_LINES) throw new ValidationError({ [field]: [`At most ${MAX_RUN_LINES} lines`] });
  const merged = new Map<string, { productId: string; variantId: string | null; qty: number }>();
  lines.forEach((line, index) => {
    if (!isValidId(line.productId)) throw new ValidationError({ [`${field}.${index}.productId`]: ["Choose an ingredient"] });
    if (line.variantId && !isValidId(line.variantId)) throw new ValidationError({ [`${field}.${index}.variantId`]: ["Choose a variant"] });
    const qty = Number(line.qty);
    if (!Number.isFinite(qty) || qty < 0 || (!allowZero && qty === 0) || qty > MAX_QTY) throw new ValidationError({ [`${field}.${index}.qty`]: [allowZero ? "A quantity, 0 or more" : "A quantity above 0"] });
    const entry = { productId: line.productId.toLowerCase(), variantId: line.variantId ? line.variantId.toLowerCase() : null, qty: roundQuantity(qty) };
    const key = recipeItemKey(entry);
    const before = merged.get(key);
    merged.set(key, { ...entry, qty: roundQuantity((before?.qty ?? 0) + entry.qty) });
  });
  return merged;
}

/**
 * Changes a planned run: the planned quantities typed (`lines`; a line at 0 is kept at 0, a new ingredient added), or, with
 * `replan`, made again from the session's plan as it is now (its guests, menu and buffer). 409 once issued.
 */
export async function updateProductionRun(id: string, input: { lines?: QtyLine[] | null; replan?: boolean | null; note?: string | null }, actor: CateringActor): Promise<ProductionRunView> {
  await assertProductionAvailable();
  assertMayPlan(actor);
  const typed = input.lines ? cleanLines(input.lines, "lines", true) : null;
  const before = await runRow(id);
  const plan = input.replan ? await sessionPlan(before.sessionId, actor) : null;
  const names = typed ? await ingredientNames([...typed.values()]) : new Map<string, { name: string; unitSymbol: string }>();
  await withTransaction("catering.production.update", async (tx) => {
    const run = await lockRun(tx, id, actor);
    if (run.status !== "planned") throw new ConflictError(`The run is ${run.status}: only a planned run changes`);
    const now = new Date();
    const existing = await tx.select().from(ctrProductionLines).where(eq(ctrProductionLines.runId, run._id)).orderBy(asc(ctrProductionLines.position));
    const byKey = new Map(existing.map((line) => [recipeItemKey({ productId: line.productId, variantId: line.variantId ?? null }), line]));
    let wanted: Array<{ productId: string; variantId: string | null; qty: number; name?: string; unitSymbol?: string }> = [];
    if (plan) {
      wanted = planLines(plan).map((line) => ({ productId: line.productId, variantId: line.variantId, qty: line.plannedQty, name: line.name, unitSymbol: line.unitSymbol }));
      // What the plan no longer names is set to 0 (rows are never deleted).
      for (const line of existing) if (!wanted.some((entry) => recipeItemKey(entry) === recipeItemKey({ productId: line.productId, variantId: line.variantId ?? null }))) wanted.push({ productId: line.productId, variantId: line.variantId ?? null, qty: 0 });
    } else if (typed) {
      wanted = [...typed.values()];
    }
    let position = existing.length;
    for (const entry of wanted) {
      const key = recipeItemKey(entry);
      const line = byKey.get(key);
      if (line) {
        await tx.update(ctrProductionLines).set({ plannedQty: entry.qty, updatedAt: now }).where(eq(ctrProductionLines._id, line._id));
      } else {
        const named = names.get(key);
        const name = entry.name ?? named?.name;
        if (!name) throw new ValidationError({ lines: ["An ingredient was not found"] });
        if (existing.length + 1 > MAX_RUN_LINES) throw new ValidationError({ lines: [`At most ${MAX_RUN_LINES} lines`] });
        await tx.insert(ctrProductionLines).values({ _id: newId(), runId: run._id, position: position++, productId: entry.productId, variantId: entry.variantId, name: name.slice(0, 200), unitSymbol: (entry.unitSymbol ?? named?.unitSymbol ?? "").slice(0, 20), plannedQty: entry.qty, createdAt: now, updatedAt: now });
      }
    }
    await tx
      .update(ctrProductionRuns)
      .set({
        ...(plan ? { guests: plan.guests, bufferPercent: plan.bufferPercent } : {}),
        ...(input.note !== undefined ? { note: input.note?.trim().slice(0, 500) || null } : {}),
        updatedAt: now,
      })
      .where(eq(ctrProductionRuns._id, run._id));
    await audit(actor.audit, { action: "UPDATE", resource: PRODUCTION_AUDIT_RESOURCE, resourceId: run._id, changes: { after: { replan: Boolean(plan), lines: wanted.length } } }, { tx });
  });
  return viewOf(await runRow(id), actor);
}

/** Names and stock units of ingredients typed by hand, by `recipeItemKey` (only stock products the business holds). */
async function ingredientNames(lines: ReadonlyArray<{ productId: string; variantId: string | null }>): Promise<Map<string, { name: string; unitSymbol: string }>> {
  const items = await readIngredientItems(lines);
  const names = new Map<string, { name: string; unitSymbol: string }>();
  for (const [key, item] of items) {
    if (!item.holdsStock || !item.shapeKnown) continue;
    names.set(key, { name: item.name, unitSymbol: item.unit.symbol });
  }
  return names;
}

/**
 * Issues a planned run: its ingredients leave stock once (see the module comment). `lines`, when given, are what was really
 * given out (each a quantity above 0; an ingredient not planned is added); otherwise the planned quantities. `issueKey` is the
 * request's idempotency key.
 */
export async function issueProductionRun(id: string, input: { lines?: QtyLine[] | null; note?: string | null; issueKey: string }, actor: CateringActor): Promise<ProductionRunView> {
  await assertProductionAvailable();
  assertMayPlan(actor);
  const issueKey = ownKey(actor, input.issueKey);
  if (!issueKey) throw new ValidationError({ issueKey: ["An idempotency key"] });
  const typed = input.lines ? cleanLines(input.lines, "lines", false) : null;
  const names = typed ? await ingredientNames([...typed.values()]) : new Map<string, { name: string; unitSymbol: string }>();
  let ledger: StockLedgerResult | null = null;
  let adjustmentId: string | null = null;
  try {
    await inStockTransaction("catering.production.issue", async (tx) => {
      ledger = null;
      adjustmentId = null;
      const run = await lockRun(tx, id, actor);
      if (run.status !== "planned") {
        if (run.issueKey === issueKey) return;
        throw new ConflictError(`The run is ${run.status}: its ingredients ${run.status === "void" ? "were never issued" : "were issued already"}`);
      }
      const [context] = await tx
        .select({ eventStatus: ctrEvents.status, eventNumber: ctrEvents.number, sessionStatus: ctrEventSessions.status, sessionName: ctrEventSessions.name })
        .from(ctrEventSessions)
        .innerJoin(ctrEvents, eq(ctrEvents._id, ctrEventSessions.eventId))
        .where(eq(ctrEventSessions._id, run.sessionId))
        .limit(1);
      if (!context) throw new NotFoundError("Session");
      if (context.sessionStatus === "cancelled") throw new ConflictError("The session is cancelled");
      if (context.eventStatus !== "confirmed" && context.eventStatus !== "in_production" && context.eventStatus !== "served") throw new ConflictError(`Event ${context.eventNumber} is ${context.eventStatus}`);
      const now = new Date();
      const existing = await tx.select().from(ctrProductionLines).where(eq(ctrProductionLines.runId, run._id)).orderBy(asc(ctrProductionLines.position));
      const byKey = new Map(existing.map((line) => [recipeItemKey({ productId: line.productId, variantId: line.variantId ?? null }), line]));
      // What leaves stock: the typed quantities, else the planned ones above 0.
      const give = typed ? [...typed.values()] : existing.filter((line) => num(line.plannedQty) > 0).map((line) => ({ productId: line.productId, variantId: line.variantId ?? null, qty: num(line.plannedQty) }));
      if (give.length === 0) throw new ConflictError("Nothing to issue: every planned quantity is 0");
      let position = existing.length;
      for (const entry of give) {
        const key = recipeItemKey(entry);
        if (byKey.has(key)) continue;
        const named = names.get(key);
        if (!named) throw new ValidationError({ lines: ["An ingredient was not found"] });
        const [added] = await tx
          .insert(ctrProductionLines)
          .values({ _id: newId(), runId: run._id, position: position++, productId: entry.productId, variantId: entry.variantId, name: named.name.slice(0, 200), unitSymbol: named.unitSymbol.slice(0, 20), plannedQty: 0, createdAt: now, updatedAt: now })
          .returning();
        if (added) byKey.set(key, added);
      }
      const recorded = await recordAppliedAdjustment(
        {
          locationId: run.locationId,
          reason: "internal_use",
          movementKind: "adjustment",
          note: `Catering production: ${context.eventNumber} · ${context.sessionName}`.slice(0, 500),
          lines: give.map((entry) => ({ productId: entry.productId, variantId: entry.variantId, qtyChange: -entry.qty })),
          source: { kind: PRODUCTION_SOURCE_KIND, id: run._id, number: context.eventNumber },
          actor: { userId: actor.operator.id, name: actor.operator.name },
        },
        tx,
      );
      ledger = recorded.ledger;
      adjustmentId = recorded.adjustment._id;
      let cost = 0;
      for (const entry of give) {
        const adjusted = recorded.adjustment.lines.find((line) => line.productId === entry.productId && (line.variantId ?? null) === entry.variantId);
        const unitCost = adjusted && adjusted.unitCost !== null && adjusted.unitCost !== undefined && Number.isFinite(Number(adjusted.unitCost)) ? Number(adjusted.unitCost) : null;
        if (unitCost !== null) cost += unitCost * entry.qty;
        const line = byKey.get(recipeItemKey(entry))!;
        await tx.update(ctrProductionLines).set({ issuedQty: entry.qty, unitCost, issueAdjustmentId: recorded.adjustment._id, updatedAt: now }).where(eq(ctrProductionLines._id, line._id));
      }
      await tx
        .update(ctrProductionRuns)
        .set({
          status: "issued",
          issueKey,
          issueAdjustmentId: recorded.adjustment._id,
          issuedCost: Math.round(cost * 10_000) / 10_000,
          issuedAt: now,
          issuedBy: isValidId(actor.operator.id) ? actor.operator.id.toLowerCase() : null,
          ...(input.note !== undefined && input.note !== null ? { note: input.note.trim().slice(0, 500) || null } : {}),
          updatedAt: now,
        })
        .where(eq(ctrProductionRuns._id, run._id));
      if (context.eventStatus === "confirmed") await setEventStatusInTx(tx, run.eventId, "in_production", actor, `Ingredients issued for ${context.sessionName}`);
      await audit(
        actor.audit,
        { action: "UPDATE", resource: PRODUCTION_AUDIT_RESOURCE, resourceId: run._id, resourceName: `${context.eventNumber} · ${context.sessionName}`, changes: { after: { status: "issued", lines: give.length, cost, adjustmentId: recorded.adjustment._id } } },
        { tx },
      );
    });
  } catch (error) {
    // Another run already took this key (a replay sent to another run): the key is this one's no more.
    if (isUniqueViolation(error)) throw new ConflictError("This request was already used to issue another run");
    throw error;
  }
  const done = ledger as StockLedgerResult | null;
  if (done) await done.afterCommit();
  // accounting: stock_adjustment (Dr catering_food_cost / Cr inventory), after the commit.
  if (adjustmentId) await postStockAdjustmentSafely(adjustmentId);
  return viewOf(await runRow(id), actor);
}

/**
 * Closes an issued run: `returns` (each 0 or more, at most what was issued) come back into stock as one gain adjustment against
 * the run, then the run's net material cost is written to the event's project once. A closed run answers as it is (a retry).
 */
export async function closeProductionRun(id: string, input: { returns?: QtyLine[] | null; note?: string | null }, actor: CateringActor): Promise<ProductionRunView> {
  await assertProductionAvailable();
  assertMayPlan(actor);
  const returns = input.returns ? cleanLines(input.returns, "returns", true) : new Map<string, { productId: string; variantId: string | null; qty: number }>();
  let ledger: StockLedgerResult | null = null;
  let adjustmentId: string | null = null;
  await inStockTransaction("catering.production.close", async (tx) => {
    ledger = null;
    adjustmentId = null;
    const run = await lockRun(tx, id, actor);
    if (run.status === "closed") return;
    if (run.status !== "issued") throw new ConflictError(`The run is ${run.status}: only an issued run is closed`);
    const [context] = await tx
      .select({ eventNumber: ctrEvents.number, projectId: ctrEvents.projectId, sessionName: ctrEventSessions.name, serveDate: ctrEventSessions.serveDate })
      .from(ctrEventSessions)
      .innerJoin(ctrEvents, eq(ctrEvents._id, ctrEventSessions.eventId))
      .where(eq(ctrEventSessions._id, run.sessionId))
      .limit(1);
    if (!context) throw new NotFoundError("Session");
    const now = new Date();
    const lines = await tx.select().from(ctrProductionLines).where(eq(ctrProductionLines.runId, run._id)).orderBy(asc(ctrProductionLines.position));
    const byKey = new Map(lines.map((line) => [recipeItemKey({ productId: line.productId, variantId: line.variantId ?? null }), line]));
    const back: Array<{ line: LineRow; qty: number }> = [];
    for (const [key, entry] of returns) {
      const line = byKey.get(key);
      if (!line) throw new ValidationError({ returns: ["An ingredient that was not issued on this run"] });
      if (entry.qty > num(line.issuedQty)) throw new ValidationError({ returns: [`${line.name}: at most ${num(line.issuedQty)} ${line.unitSymbol} came back`] });
      if (entry.qty > 0) back.push({ line, qty: entry.qty });
    }
    let returnedCost = 0;
    let returnAdjustmentId: string | null = null;
    if (back.length > 0) {
      const recorded = await recordAppliedAdjustment(
        {
          locationId: run.locationId,
          reason: "found",
          movementKind: "adjustment",
          note: `Catering production returned: ${context.eventNumber} · ${context.sessionName}`.slice(0, 500),
          lines: back.map(({ line, qty }) => ({ productId: line.productId, variantId: line.variantId ?? null, qtyChange: qty })),
          source: { kind: PRODUCTION_SOURCE_KIND, id: run._id, number: context.eventNumber },
          actor: { userId: actor.operator.id, name: actor.operator.name },
        },
        tx,
      );
      ledger = recorded.ledger;
      adjustmentId = recorded.adjustment._id;
      returnAdjustmentId = recorded.adjustment._id;
      for (const { line, qty } of back) {
        const adjusted = recorded.adjustment.lines.find((entry) => entry.productId === line.productId && (entry.variantId ?? null) === (line.variantId ?? null));
        const unitCost = adjusted && adjusted.unitCost !== null && adjusted.unitCost !== undefined && Number.isFinite(Number(adjusted.unitCost)) ? Number(adjusted.unitCost) : null;
        if (unitCost !== null) returnedCost += unitCost * qty;
        await tx.update(ctrProductionLines).set({ returnedQty: qty, returnAdjustmentId: recorded.adjustment._id, updatedAt: now }).where(eq(ctrProductionLines._id, line._id));
      }
    }
    returnedCost = Math.round(returnedCost * 10_000) / 10_000;
    await tx
      .update(ctrProductionRuns)
      .set({
        status: "closed",
        returnedCost,
        returnAdjustmentId,
        closedAt: now,
        closedBy: isValidId(actor.operator.id) ? actor.operator.id.toLowerCase() : null,
        ...(input.note !== undefined && input.note !== null ? { note: input.note.trim().slice(0, 500) || null } : {}),
        updatedAt: now,
      })
      .where(eq(ctrProductionRuns._id, run._id));
    // The run's material cost in the event's profit and loss, once (§২ row 16).
    const net = num(run.issuedCost) - returnedCost;
    if (context.projectId && net > 0) {
      await addProjectCostOnceInTx(tx, {
        projectId: context.projectId,
        kind: "material",
        day: String(context.serveDate),
        description: `Ingredients: ${context.eventNumber} · ${context.sessionName}`,
        amount: net,
        sourceKind: PRODUCTION_SOURCE_KIND,
        sourceId: run._id,
      });
    }
    await audit(
      actor.audit,
      { action: "UPDATE", resource: PRODUCTION_AUDIT_RESOURCE, resourceId: run._id, resourceName: `${context.eventNumber} · ${context.sessionName}`, changes: { after: { status: "closed", returned: back.length, returnedCost, netCost: net } } },
      { tx },
    );
  });
  const done = ledger as StockLedgerResult | null;
  if (done) await done.afterCommit();
  // accounting: stock_adjustment (Dr inventory / Cr catering_food_cost), after the commit.
  if (adjustmentId) await postStockAdjustmentSafely(adjustmentId);
  return viewOf(await runRow(id), actor);
}

/** Voids a planned run (its session goes on: a new run may be made). 409 once issued. */
export async function voidProductionRun(id: string, input: { reason: string }, actor: CateringActor): Promise<ProductionRunView> {
  await assertProductionAvailable();
  assertMayPlan(actor);
  const reason = input.reason?.trim();
  if (!reason) throw new ValidationError({ reason: ["Say why"] });
  await withTransaction("catering.production.void", async (tx) => {
    const run = await lockRun(tx, id, actor);
    if (run.status === "void") return;
    if (run.status !== "planned") throw new ConflictError(`The run is ${run.status}: its ingredients left stock, close it instead`);
    const now = new Date();
    await tx.update(ctrProductionRuns).set({ status: "void", voidedAt: now, voidReason: reason.slice(0, 300), updatedAt: now }).where(eq(ctrProductionRuns._id, run._id));
    await audit(actor.audit, { action: "UPDATE", resource: PRODUCTION_AUDIT_RESOURCE, resourceId: run._id, changes: { after: { status: "void", reason } } }, { tx });
  });
  return viewOf(await runRow(id), actor);
}

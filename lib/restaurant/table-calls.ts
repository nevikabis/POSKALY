import "server-only";

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { rstTableCalls, rstTables } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { canAccessLocation } from "@/lib/access/scope";
import { audit, createSystemAuditContext } from "@/lib/audit";
import { newId } from "@/lib/ids";
import { bumpBranchChanges } from "./notify";
import { requireQrTable, spendGuestAllowance, type GuestContext } from "./qr-guest";
import { GUEST_CALL_KINDS, isGuestCallKind, type GuestCallKind, type TableCallKind } from "./qr-values";
import type { TabActor } from "./restaurant-actor";
import { isId, mayDo, scopeOfActor } from "./tab-store";
import type { QrTable } from "./table-qr";

/**
 * CG-34 (D-468): a guest's call from the table's QR menu: "Call waiter" or "Ask for the bill". One open call of a kind
 * per table: pressing again while it is open is the same call (no new row, no new bell). The call rings the table's
 * bell on the floor until a person with the floor's key acknowledges it. Raising is rate limited (the table, the
 * address); both steps are audited, and the branch's screens hear them (the change counter).
 */

const TABLES_RIGHT = "restaurant.tables";

export interface TableCallView {
  id: string;
  locationId: string;
  tableId: string;
  tableName: string;
  kind: TableCallKind;
  status: "open" | "acknowledged";
  raisedAt: Date;
  acknowledgedAt: Date | null;
  acknowledgedBy: string | null;
}

/** What the guest reads of a call: its kind and since when it is open. */
export interface GuestCallView {
  kind: GuestCallKind;
  status: "open" | "acknowledged";
  raisedAt: Date;
}

type CallRow = typeof rstTableCalls.$inferSelect;

async function viewsOf(rows: readonly CallRow[], executor: Executor = db): Promise<TableCallView[]> {
  if (rows.length === 0) return [];
  const tables = await executor.select({ id: rstTables._id, name: rstTables.name }).from(rstTables).where(inArray(rstTables._id, [...new Set(rows.map((row) => row.tableId))]));
  const nameOf = new Map(tables.map((table) => [table.id, table.name]));
  return rows.map((row) => ({
    id: row._id,
    locationId: row.locationId,
    tableId: row.tableId,
    tableName: nameOf.get(row.tableId) ?? "",
    kind: row.kind,
    status: row.status,
    raisedAt: row.raisedAt,
    acknowledgedAt: row.acknowledgedAt ?? null,
    acknowledgedBy: row.acknowledgedBy ?? null,
  }));
}

/** A branch's open calls, oldest first: the bells on the floor. */
export async function openTableCalls(locationId: string, executor: Executor = db): Promise<TableCallView[]> {
  const rows = await executor
    .select()
    .from(rstTableCalls)
    .where(and(eq(rstTableCalls.locationId, locationId), eq(rstTableCalls.status, "open")))
    .orderBy(asc(rstTableCalls.raisedAt), asc(rstTableCalls._id))
    .limit(200);
  return viewsOf(rows, executor);
}

/** One table's open calls, for its guest's page. */
export async function openCallsOfTable(table: Pick<QrTable, "id">): Promise<GuestCallView[]> {
  const rows = await db
    .select({ kind: rstTableCalls.kind, status: rstTableCalls.status, raisedAt: rstTableCalls.raisedAt })
    .from(rstTableCalls)
    .where(and(eq(rstTableCalls.tableId, table.id), eq(rstTableCalls.status, "open"), inArray(rstTableCalls.kind, [...GUEST_CALL_KINDS])))
    .orderBy(asc(rstTableCalls.raisedAt));
  return rows as GuestCallView[];
}

const guestCallViewOf = (row: Pick<CallRow, "kind" | "status" | "raisedAt">): GuestCallView => ({ kind: row.kind as GuestCallKind, status: row.status, raisedAt: row.raisedAt });

/** A guest calls a waiter or asks for the bill from the table's code: the open call of that kind, made once. */
export async function raiseTableCall(token: unknown, input: { kind: unknown }, context: GuestContext): Promise<{ call: GuestCallView; created: boolean }> {
  const now = context.now ?? new Date();
  const table = await requireQrTable(token);
  if (!isGuestCallKind(input.kind)) throw new ValidationError({ kind: ["Call a waiter or ask for the bill"] });
  const kind = input.kind;
  await spendGuestAllowance("calls", table, context.ip);
  return withTransaction("restaurant.calls.raise", async (tx) => {
    // One statement settles the race between two presses: the partial unique key on an open call of a kind.
    const [made] = await tx
      .insert(rstTableCalls)
      .values({ _id: newId(), locationId: table.locationId, tableId: table.id, kind, status: "open", raisedAt: now, createdAt: now, updatedAt: now })
      .onConflictDoNothing({ target: [rstTableCalls.tableId, rstTableCalls.kind], where: sql`${rstTableCalls.status} = 'open'` })
      .returning();
    if (!made) {
      const [open] = await tx.select().from(rstTableCalls).where(and(eq(rstTableCalls.tableId, table.id), eq(rstTableCalls.kind, kind), eq(rstTableCalls.status, "open"))).limit(1);
      if (!open) throw new NotFoundError("Call");
      return { call: guestCallViewOf(open), created: false };
    }
    await audit(
      context.audit ?? createSystemAuditContext(),
      {
        action: "CREATE",
        resource: "restaurantTableCall",
        resourceId: made._id,
        resourceName: table.name,
        changes: { summary: kind === "bill" ? `A guest at ${table.name} asked for the bill` : `A guest at ${table.name} called a waiter` },
        metadata: { via: "table_qr", tableId: table.id, locationId: table.locationId, kind },
      },
      { tx },
    );
    await bumpBranchChanges(tx, table.locationId, now);
    return { call: guestCallViewOf(made), created: true };
  });
}

/** A person with the floor's key acknowledges a call: the table's bell stops. Acknowledging it again answers it as it is. */
export async function acknowledgeTableCall(actor: Pick<TabActor, "operator" | "audit">, callId: string, options: { now?: Date } = {}): Promise<{ call: TableCallView; replayed: boolean }> {
  const now = options.now ?? new Date();
  const id = String(callId ?? "").toLowerCase();
  const [call] = isId(id) ? await db.select().from(rstTableCalls).where(eq(rstTableCalls._id, id)).limit(1) : [];
  if (!call || !canAccessLocation(scopeOfActor(actor), call.locationId)) throw new NotFoundError("Call");
  if (!mayDo(actor, TABLES_RIGHT)) throw new AuthorizationError("You cannot answer the tables' calls");
  if (call.status === "acknowledged") return { call: (await viewsOf([call]))[0]!, replayed: true };
  const by = actor.operator.id || null;
  const changed = await withTransaction("restaurant.calls.acknowledge", async (tx) => {
    const [done] = await tx
      .update(rstTableCalls)
      .set({ status: "acknowledged", acknowledgedAt: now, acknowledgedBy: by, updatedAt: now })
      .where(and(eq(rstTableCalls._id, call._id), eq(rstTableCalls.status, "open")))
      .returning();
    if (!done) return null;
    const [table] = await tx.select({ name: rstTables.name }).from(rstTables).where(eq(rstTables._id, done.tableId)).limit(1);
    await audit(
      actor.audit,
      {
        action: "STATUS_CHANGE",
        resource: "restaurantTableCall",
        resourceId: done._id,
        resourceName: table?.name ?? "",
        changes: { before: { status: "open" }, after: { status: "acknowledged" }, summary: `${done.kind === "bill" ? "The bill asked for" : "The waiter called"} at ${table?.name ?? "a table"} was answered` },
        metadata: { tableId: done.tableId, kind: done.kind, waitedSeconds: Math.max(0, Math.round((now.getTime() - done.raisedAt.getTime()) / 1000)) },
      },
      { tx },
    );
    await bumpBranchChanges(tx, done.locationId, now);
    return done;
  });
  const [current] = changed ? [changed] : await db.select().from(rstTableCalls).where(eq(rstTableCalls._id, call._id)).limit(1);
  return { call: (await viewsOf([current!]))[0]!, replayed: !changed };
}

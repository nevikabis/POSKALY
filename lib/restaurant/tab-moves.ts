import "server-only";

import { and, eq, sql } from "drizzle-orm";
import { ValidationError } from "@/lib/api/errors";
import { canAccessLocation, scopeOf } from "@/lib/access/scope";
import { auditInTransaction } from "@/lib/audit";
import { findCustomerForSale } from "@/lib/customers/customers";
import { newId } from "@/lib/ids";
import { db } from "@/lib/pg/client";
import { rstTables, rstTabs, saleDraftLines, saleDrafts } from "@/lib/pg/schema";
import { sqlState, withTransaction, type Tx } from "@/lib/pg/transaction";
import { loadPosOperatorById } from "@/lib/pos/operator";
import { approvalMetadata, type ManagerApprovalInput } from "@/lib/pos/manager-approval";
import { cancelDeliveryOfTab } from "./delivery-store";
import { moveTabTickets, type KitchenTicketView } from "./kitchen";
import { splitPartExtensions } from "./kitchen-lines";
import { bumpBranchChanges } from "./notify";
import type { TabActor } from "./restaurant-actor";
import { RESTAURANT_LIMITS, isTabKind, type TabKind } from "./restaurant-values";
import { approveSentVoid, assertTabWriter, lineRequestOf, tabIdOf, voidLinesIn, type LineQtyInput } from "./tab-lines";
import { onceByKey, recordTabRequest, tabRequestKeyOf, type TabRequestKind } from "./tab-requests";
import { assertTableSeatable, markTablesLeft, tableTakenAgain } from "./table-state";
import { openLinesPricedFor, writeRepricedLines } from "./tab-reprice";
import {
  OVERRIDE_RIGHT,
  TAB_SOURCE,
  assertOverrideReason,
  assertRegisterAt,
  assertRegisterNamed,
  assertTabOwner,
  auditOwnerOverride,
  claimTab,
  isId,
  mayDo,
  nextLinePosition,
  ownerOverrideOf,
  readTab,
  requireOpenTabAt,
  requireOwnedTabAt,
  requireWritableTab,
  sectionOfTable,
  settleTableFlag,
  textOrNull,
  versionOf,
  writerRegisterOf,
  type TabView,
} from "./tab-store";

/**
 * Moving tabs (Posmic RST3, D-328): changing a tab's facts, moving it to another table, merging tabs into one,
 * splitting items into a new tab (a split bill by items: each tab is paid on its own), cancelling one, and taking one
 * over to another till. Every move claims each tab it touches at the version the caller read, in id order (two moves
 * over the same tabs never wait on each other in a circle), and moves the branch's change counter.
 *
 * v1.1 (PLAN.md D2): no service charge or channel fees to waive, no deliveries, no tab parts.
 */

function guestsOf(value: unknown): number | null {
  if (value === null) return null;
  const { min, max } = RESTAURANT_LIMITS.guests;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new ValidationError({ guests: [`Guests are ${min} to ${max}`] });
  return value;
}

async function tableOfBranch(tableId: string, locationId: string): Promise<{ id: string; name: string }> {
  const [table] = isId(tableId)
    ? await db.select({ id: rstTables._id, name: rstTables.name, locationId: rstTables.locationId, isActive: rstTables.isActive }).from(rstTables).where(eq(rstTables._id, tableId)).limit(1)
    : [];
  if (!table || table.locationId !== locationId || !table.isActive) throw new ValidationError({ tableId: ["Choose a table of this branch"] });
  return { id: table.id, name: table.name };
}

/** A waiter for a tab: a member of staff who works at its branch. */
async function waiterAt(userId: string, locationId: string): Promise<boolean> {
  const member = await loadPosOperatorById(userId);
  return member !== null && canAccessLocation(scopeOf(member), locationId);
}

/** The branches' screens hear that these tabs changed (one counter move per branch). */
async function announce(tx: Tx, tabs: ReadonlyArray<Pick<TabView, "locationId">>, now: Date): Promise<void> {
  for (const locationId of new Set(tabs.map((tab) => tab.locationId))) await bumpBranchChanges(tx, locationId, now);
}

/** A move's answer, read in its transaction and kept under its key (if any). */
async function answered<T>(tx: Tx, key: string | null, entry: { kind: TabRequestKind; tabId: string; writer: string | null }, answer: T): Promise<T> {
  await recordTabRequest(tx, key, { kind: entry.kind, tabId: entry.tabId, registerId: entry.writer, answer });
  return answer;
}

const tabIn = async (tx: Tx, tabId: string): Promise<TabView> => (await readTab(tabId, tx))!;

async function after(tabId: string): Promise<TabView> {
  return (await readTab(tabId))!;
}

// ---------------------------------------------------------------------------------------------
// Facts

export interface TabChange {
  version: unknown;
  label?: string | null;
  guests?: number | null;
  serverId?: string | null;
  customerId?: string | null;
  notes?: string | null;
  /** The write's key; the same key again answers the first answer. */
  clientRequestId?: string | null;
}

/**
 * Changes a tab's label, guests, waiter, customer or notes. A new customer prices the items not yet sent again for them;
 * a new waiter must work at the tab's branch.
 */
export async function updateTab(actor: TabActor, tabId: string, change: TabChange, options: { now?: Date } = {}): Promise<TabView> {
  await assertTabWriter(actor);
  const key = tabRequestKeyOf(change.clientRequestId);
  return onceByKey(key, "update", tabIdOf(tabId), () => requireWritableTab(actor, tabId), async () => {
    const now = options.now ?? new Date();
    const version = versionOf(change.version);
    // Only the register that owns the tab writes it.
    const tab = await requireOwnedTabAt(actor, tabId, version);
    const label = change.label === undefined ? undefined : textOrNull(change.label, RESTAURANT_LIMITS.tabLabel);
    if (change.label !== undefined && !label) throw new ValidationError({ label: ["Give the tab a name"] });
    const guests = change.guests === undefined ? undefined : guestsOf(change.guests);
    const serverId = change.serverId === undefined ? undefined : change.serverId ? String(change.serverId).toLowerCase() : null;
    const customerId = change.customerId === undefined ? undefined : change.customerId ? String(change.customerId).toLowerCase() : null;
    if (customerId && !(await findCustomerForSale(customerId))) throw new ValidationError({ customerId: ["Customer not found"] });
    // A new waiter works at the tab's branch; the same one again asks nothing.
    if (serverId && serverId !== tab.serverId && !(await waiterAt(serverId, tab.locationId))) throw new ValidationError({ serverId: ["Choose a waiter of this branch"] });
    // A new customer prices the items not yet sent again, for their group (tab-reprice.ts).
    const repriced = customerId !== undefined && customerId !== tab.customerId ? await openLinesPricedFor(tab, customerId) : [];
    try {
      return await withTransaction("restaurant.tab.update", async (tx) => {
        await claimTab(tx, tab.id, version, actor, now, {
          ...(customerId !== undefined ? { customerId } : {}),
          ...(change.notes !== undefined ? { notes: textOrNull(change.notes, 4000) } : {}),
        });
        if (repriced.length > 0) await writeRepricedLines(tx, tab.id, repriced, now);
        await tx
          .update(rstTabs)
          .set({
            ...(label !== undefined && label !== null ? { label } : {}),
            ...(guests !== undefined ? { guests } : {}),
            ...(serverId !== undefined ? { serverId } : {}),
            updatedAt: now,
          })
          .where(eq(rstTabs.draftId, tab.id));
        await announce(tx, [tab], now);
        await auditOwnerOverride(tx, actor, tab, "update");
        return answered(tx, key, { kind: "update", tabId: tab.id, writer: writerRegisterOf(actor) }, await tabIn(tx, tab.id));
      });
    } catch (error) {
      if (sqlState(error) === "23503") throw new ValidationError({ serverId: ["Choose a member of staff"] });
      throw error;
    }
  });
}

/** Moves a tab to another table of its branch, or off a table (to eating in or a pickup). A label that was the old table's name becomes the new one's. */
export async function transferTab(
  actor: TabActor,
  tabId: string,
  input: { version: unknown; tableId?: string | null; kind?: string | null; clientRequestId?: string | null },
  options: { now?: Date } = {},
): Promise<TabView> {
  await assertTabWriter(actor);
  const key = tabRequestKeyOf(input.clientRequestId);
  return onceByKey(key, "transfer", tabIdOf(tabId), () => requireWritableTab(actor, tabId), async () => {
    const now = options.now ?? new Date();
    const version = versionOf(input.version);
    // Only the register that owns the tab writes it.
    const tab = await requireOwnedTabAt(actor, tabId, version);
    const table = input.tableId ? await tableOfBranch(String(input.tableId).toLowerCase(), tab.locationId) : null;
    const asked = table ? "table" : (input.kind ?? (tab.kind === "table" ? "dine_in" : tab.kind));
    if (!isTabKind(asked) || asked === "delivery" || (asked === "table") !== Boolean(table)) throw new ValidationError({ tableId: ["Choose the table, or dine-in or pickup"] });
    const kind: TabKind = asked;
    if (table?.id === tab.tableId && kind === tab.kind) return tab;
    const label = tab.tableName && tab.label === tab.tableName ? (table?.name ?? (kind === "pickup" ? "Pickup" : "Dine-in")) : tab.label;
    return withTransaction("restaurant.tab.transfer", async (tx) => {
      await claimTab(tx, tab.id, version, actor, now, { fulfillmentKind: kind });
      // A blocked table cannot be moved to.
      if (table && table.id !== tab.tableId) await assertTableSeatable(tx, table.id, now);
      // The tab takes its new table's section (none off a table), for the sales by section.
      await tx.update(rstTabs).set({ tableId: table?.id ?? null, label, sectionId: await sectionOfTable(tx, table?.id ?? null), updatedAt: now }).where(eq(rstTabs.draftId, tab.id));
      // The new table is taken; the old one waits to be cleared when no tab is left at it.
      if (table && table.id !== tab.tableId) await tableTakenAgain(tx, table.id, now);
      if (tab.tableId && tab.tableId !== table?.id) await markTablesLeft(tx, [tab.tableId], now, [tab.id]);
      // The table it left may now hold one tab: its merge flag goes.
      await settleTableFlag(tx, tab.tableId, now);
      await announce(tx, [tab], now);
      await auditOwnerOverride(tx, actor, tab, "transfer");
      return answered(tx, key, { kind: "transfer", tabId: tab.id, writer: writerRegisterOf(actor) }, await tabIn(tx, tab.id));
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Merge and split

/** Moves lines onto a tab after its own, keeping their ids (a ticket's items still name them). */
async function moveLines(tx: Tx, lineIds: readonly string[], toTabId: string, now: Date): Promise<void> {
  let position = await nextLinePosition(tx, toTabId);
  for (const id of lineIds) {
    await tx.update(saleDraftLines).set({ draftId: toTabId, position: position++, updatedAt: now }).where(eq(saleDraftLines._id, id));
  }
}

/**
 * Merges tabs into one: their items (sent or not, voided ones for the record) and kitchen tickets move to it, their
 * guests add up, and each merged tab is closed as cancelled with a note naming the tab it went into. All on one branch.
 */
export async function mergeTabs(
  actor: TabActor,
  intoId: string,
  input: { version: unknown; from: ReadonlyArray<{ tabId: string; version: unknown }>; clientRequestId?: string | null },
  options: { now?: Date } = {},
): Promise<TabView> {
  await assertTabWriter(actor);
  const key = tabRequestKeyOf(input.clientRequestId);
  return onceByKey(key, "merge", tabIdOf(intoId), () => requireWritableTab(actor, intoId), async () => {
    const now = options.now ?? new Date();
    const version = versionOf(input.version);
    if (!Array.isArray(input.from) || input.from.length === 0) throw new ValidationError("Choose the tabs to merge");
    if (input.from.length > 20) throw new ValidationError("Merge at most 20 tabs at once");
    const into = await requireOwnedTabAt(actor, intoId, version);
    // The tabs merged in are this till's too, unless a manager merges another till's (two tabs a table got from two tills).
    const writer = mayDo(actor, OVERRIDE_RIGHT) ? null : writerRegisterOf(actor);
    const from: Array<{ tab: TabView; version: number }> = [];
    for (const asked of input.from) {
      const askedVersion = versionOf(asked?.version);
      const tab = await requireOpenTabAt(actor, String(asked?.tabId ?? ""), askedVersion);
      assertTabOwner(tab, writer);
      if (tab.id === into.id || from.some((entry) => entry.tab.id === tab.id)) throw new ValidationError("A tab is named twice");
      if (tab.locationId !== into.locationId) throw new ValidationError("Tabs merge within one branch");
      from.push({ tab, version: askedVersion });
    }
    if (into.lines.length + from.reduce((sum, entry) => sum + entry.tab.lines.length, 0) > RESTAURANT_LIMITS.linesPerTab) throw new ValidationError(`A tab holds at most ${RESTAURANT_LIMITS.linesPerTab} items`);
    const guests = [into, ...from.map((entry) => entry.tab)].reduce<number | null>((sum, tab) => (tab.guests === null ? sum : (sum ?? 0) + tab.guests), null);
    return withTransaction("restaurant.tab.merge", async (tx) => {
      const claims = [{ id: into.id, version, set: {} }, ...from.map((entry) => ({ id: entry.tab.id, version: entry.version, set: { status: "cancelled" as const, notes: [entry.tab.notes, `Merged into ${into.label}`].filter(Boolean).join("\n") } }))];
      for (const claim of claims.sort((a, b) => (a.id < b.id ? -1 : 1))) await claimTab(tx, claim.id, claim.version, actor, now, claim.set);
      for (const entry of from) {
        await moveLines(tx, entry.tab.lines.map((line) => line.id), into.id, now);
        await moveTabTickets(tx, entry.tab.id, into.id, now);
      }
      await tx.update(rstTabs).set({ guests: guests === null ? null : Math.min(guests, RESTAURANT_LIMITS.guests.max), updatedAt: now }).where(eq(rstTabs.draftId, into.id));
      // A table the merged tabs leave empty waits to be cleared.
      await markTablesLeft(tx, from.map((entry) => entry.tab.tableId).filter((id) => id !== into.tableId), now, from.map((entry) => entry.tab.id));
      // A table flagged `needsMerge` is cleared once one open tab is left on it.
      for (const tableId of new Set([into.tableId, ...from.map((entry) => entry.tab.tableId)])) await settleTableFlag(tx, tableId, now);
      await announce(tx, [into], now);
      await auditOwnerOverride(tx, actor, into, "merge");
      return answered(tx, key, { kind: "merge", tabId: into.id, writer: writerRegisterOf(actor) }, await tabIn(tx, into.id));
    });
  });
}

interface SplitInput {
  version: unknown;
  lines: readonly LineQtyInput[];
  label?: string | null;
  guests?: number | null;
  tableId?: string | null;
  clientRequestId?: string | null;
}

/**
 * Splits items off into a new tab (a bill split by items): whole lines move with their ids, part of a line is copied
 * with that quantity and the rest stays. The new tab sits where the old one does (or at the table named) and is paid on
 * its own.
 */
export async function splitTab(actor: TabActor, tabId: string, input: SplitInput, options: { now?: Date } = {}): Promise<{ from: TabView; to: TabView }> {
  await assertTabWriter(actor);
  const key = tabRequestKeyOf(input.clientRequestId);
  return onceByKey(key, "split", tabIdOf(tabId), () => requireWritableTab(actor, tabId), () => splitOnce(actor, tabId, input, key, options));
}

async function splitOnce(actor: TabActor, tabId: string, input: SplitInput, key: string | null, options: { now?: Date }): Promise<{ from: TabView; to: TabView }> {
  const now = options.now ?? new Date();
  const version = versionOf(input.version);
  const tab = await requireOwnedTabAt(actor, tabId, version);
  const asked = lineRequestOf(tab, input.lines, "move");
  const table = input.tableId ? await tableOfBranch(String(input.tableId).toLowerCase(), tab.locationId) : tab.tableId ? { id: tab.tableId, name: tab.tableName ?? tab.label } : null;
  const kind: TabKind = table ? "table" : tab.kind === "table" ? "dine_in" : tab.kind;
  const [open] = table
    ? await db
        .select({ count: sql<number>`count(*)::int` })
        .from(rstTabs)
        .innerJoin(saleDrafts, eq(saleDrafts._id, rstTabs.draftId))
        .where(and(eq(rstTabs.tableId, table.id), eq(saleDrafts.status, "open")))
    : [{ count: 1 }];
  const label = textOrNull(input.label, RESTAURANT_LIMITS.tabLabel) ?? `${(table?.name ?? tab.label).slice(0, RESTAURANT_LIMITS.tabLabel - 4)} · ${(open?.count ?? 1) + 1}`;
  const guests = input.guests === undefined ? null : guestsOf(input.guests);
  const newTabId = newId();
  return withTransaction("restaurant.tab.split", async (tx) => {
    await claimTab(tx, tab.id, version, actor, now);
    await tx.insert(saleDrafts).values({
      _id: newTabId,
      source: TAB_SOURCE,
      customerId: null,
      fulfillmentKind: kind,
      status: "open",
      locationId: tab.locationId,
      registerId: tab.registerId,
      version: 1,
      notes: `Split from ${tab.label}`,
      actorKind: actor.actor.kind,
      actorId: actor.actor.id,
      createdAt: now,
      updatedAt: now,
    });
    // The new tab has the same owner.
    await tx.insert(rstTabs).values({ draftId: newTabId, locationId: tab.locationId, tableId: table?.id ?? null, label, guests, serverId: tab.serverId, ownerRegisterId: tab.ownerRegisterId, sectionId: await sectionOfTable(tx, table?.id ?? null), createdAt: now, updatedAt: now });
    const whole: string[] = [];
    let position = 0;
    for (const { lineId, qty } of asked) {
      const line = tab.lines.find((candidate) => candidate.id === lineId)!;
      if (qty >= line.qty) {
        whole.push(line.id);
        continue;
      }
      await tx.update(saleDraftLines).set({ qty: line.qty - qty, updatedAt: now }).where(and(eq(saleDraftLines._id, line.id), eq(saleDraftLines.status, line.status)));
      const [original] = await tx.select().from(saleDraftLines).where(eq(saleDraftLines._id, line.id)).limit(1);
      // A part of a sent line keeps its root's kitchen reference (kitchenLineId ?? id), however often it is split.
      await tx.insert(saleDraftLines).values({ ...original!, _id: newId(), draftId: newTabId, position: position++, qty, extensions: { ...splitPartExtensions(original!), splitFrom: line.id }, createdAt: now, updatedAt: now });
    }
    if (whole.length > 0) await moveLines(tx, whole, newTabId, now);
    if (table) await tableTakenAgain(tx, table.id, now);
    await announce(tx, [tab], now);
    await auditOwnerOverride(tx, actor, tab, "split");
    return answered(tx, key, { kind: "split", tabId: tab.id, writer: writerRegisterOf(actor) }, { from: await tabIn(tx, tab.id), to: await tabIn(tx, newTabId) });
  });
}

// ---------------------------------------------------------------------------------------------
// Cancel

/**
 * Cancels a tab: its items are voided. Items sent to the kitchen take a reason and `pos.void` (or a colleague's PIN), as
 * voiding them one by one does, and the kitchen is told. A manager's cancel from no till takes a reason whatever the
 * kitchen has (`assertOverrideReason`). Recorded in the Activity log.
 */
export async function cancelTab(
  actor: TabActor,
  tabId: string,
  input: { version: unknown; reason?: string | null; approval?: ManagerApprovalInput | null },
  options: { now?: Date } = {},
): Promise<{ tab: TabView; tickets: KitchenTicketView[] }> {
  await assertTabWriter(actor);
  const now = options.now ?? new Date();
  const version = versionOf(input.version);
  const tab = await requireOwnedTabAt(actor, tabId, version);
  const live = tab.lines.filter((line) => line.status === "open" || line.status === "sent");
  const sent = live.filter((line) => line.status === "sent");
  const reason = textOrNull(input.reason, RESTAURANT_LIMITS.reason);
  assertOverrideReason(actor, reason, "Say why the tab is cancelled");
  if (sent.length > 0 && !reason) throw new ValidationError({ reason: ["Say why the tab is cancelled"] });
  const approval = sent.length > 0 ? await approveSentVoid(actor, tab, input.approval, now) : null;
  const result = await withTransaction("restaurant.tab.cancel", async (tx) => {
    await claimTab(tx, tab.id, version, actor, now, { status: "cancelled", ...(reason ? { notes: [tab.notes, `Cancelled: ${reason}`].filter(Boolean).join("\n") } : {}) });
    const voided = await voidLinesIn(tx, tab, live.map((line) => ({ lineId: line.id, qty: line.qty })), { actor, reason, now });
    // The table's last tab cancelled: it waits to be cleared.
    await markTablesLeft(tx, [tab.tableId], now, [tab.id]);
    await settleTableFlag(tx, tab.tableId, now);
    // rst-t4 (posmic CG-35): a delivery's tab cancelled cancels the delivery.
    await cancelDeliveryOfTab(tx, tab.id, reason, now);
    await announce(tx, [tab], now);
    // The cancel, its voids and whose PIN approved them commit together.
    await auditInTransaction(tx, actor.audit, {
      action: "STATUS_CHANGE",
      resource: "restaurantTab",
      resourceId: tab.id,
      resourceName: tab.label,
      changes: { before: { status: "open" }, after: { status: "cancelled" } },
      metadata: { reason, voided: voided.voidedSent.map((item) => ({ lineId: item.lineId, name: item.name, qty: item.qty })), ...approvalMetadata(approval), ...ownerOverrideOf(actor, tab) },
    });
    return voided;
  });
  return { tab: await after(tab.id), tickets: result.tickets };
}

// ---------------------------------------------------------------------------------------------
// Take-over (Posmic W7.T3, decisions F3)

/**
 * Takes a tab over to a register: it becomes the tab's owner, so only it writes from then on, checked against the
 * version the caller read (another answers 409 with the version it has). Online only: it is never queued. A paired till
 * takes it to its own register; a writer at none names one of the tab's branch. `reason` is why, kept in the Activity log
 * with the take-over: a manager moving an order off a till from no till must give one (400 without, `assertOverrideReason`);
 * a till taking an order to itself need not.
 */
export async function takeOverTab(actor: TabActor, tabId: string, input: { version: unknown; registerId?: string | null; reason?: string | null }, options: { now?: Date } = {}): Promise<TabView> {
  await assertTabWriter(actor);
  const now = options.now ?? new Date();
  const version = versionOf(input.version);
  const named = input.registerId ? String(input.registerId).toLowerCase() : null;
  if (actor.registerId && named && named !== actor.registerId) throw new ValidationError({ registerId: ["A till takes a tab over to its own register"] });
  // A till takes a tab over to the register it names in X-Register-Id; only a manager names one from no till, and says why.
  assertRegisterNamed(actor);
  const reason = textOrNull(input.reason, RESTAURANT_LIMITS.reason);
  assertOverrideReason(actor, reason, "Say why the tab is moved to another till");
  const registerId = writerRegisterOf(actor, named);
  if (!registerId) throw new ValidationError({ registerId: ["Choose the register taking the tab"] });
  const tab = await requireOpenTabAt(actor, tabId, version);
  await assertRegisterAt(actor, registerId, tab.locationId);
  if (tab.ownerRegisterId === registerId) return tab;
  const taken = await withTransaction("restaurant.tab.takeOver", async (tx) => {
    await claimTab(tx, tab.id, version, actor, now);
    await tx.update(rstTabs).set({ ownerRegisterId: registerId, updatedAt: now }).where(eq(rstTabs.draftId, tab.id));
    await announce(tx, [tab], now);
    await auditInTransaction(tx, actor.audit, {
      action: "UPDATE",
      resource: "restaurantTab",
      resourceId: tab.id,
      resourceName: tab.label,
      changes: { before: { ownerRegisterId: tab.ownerRegisterId }, after: { ownerRegisterId: registerId } },
      metadata: { takeOver: true, ...(reason ? { reason } : {}), ...ownerOverrideOf(actor, tab) },
    });
    return tabIn(tx, tab.id);
  });
  return taken;
}

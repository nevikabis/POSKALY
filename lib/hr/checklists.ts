import "server-only";

import { and, asc, eq, isNull, max, sql } from "drizzle-orm";
import * as z from "zod";
import { AuthorizationError, ConflictError, NotFoundError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { hrCan, type HrActor } from "@/lib/hr/hr-actor";
import { CHECKLIST_LISTS, type ChecklistList } from "@/lib/hr/hr-values";
import { loadPayEmployee } from "@/lib/hr/pay-access";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employeeChecklistItems } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Joining and leaving checklists (docs/HRM_PLAN.md P33): Settings → HR keeps
 * the two lists; each HR file gets its own copy, so a later change to the
 * list leaves the copies alone.
 *
 * The joining list is copied when a file is made by hand (Employees → Add)
 * and when someone is hired again; the leaving list when their employment is
 * ended. A file made before the list existed gets it from the "Add the
 * checklist" button. Ticking a step records who did it and when.
 */

const MANAGE = "hr.manage_employees";

export interface ChecklistItemView {
  id: string;
  list: ChecklistList;
  label: string;
  position: number;
  doneAt: string | null;
  doneByName: string | null;
}

export interface EmployeeChecklists {
  onboarding: ChecklistItemView[];
  offboarding: ChecklistItemView[];
  /** Settings → HR has steps for a list this file has none of yet: the button may copy them. */
  canStart: Record<ChecklistList, boolean>;
  canTick: boolean;
}

export const ChecklistStartSchema = z.object({ list: z.enum(CHECKLIST_LISTS) });
export const ChecklistTickSchema = z.object({ done: z.boolean() });

function itemView(row: typeof employeeChecklistItems.$inferSelect): ChecklistItemView {
  return {
    id: row._id,
    list: row.list,
    label: row.label,
    position: row.position,
    doneAt: row.doneAt ? row.doneAt.toISOString() : null,
    doneByName: row.doneByName ?? null,
  };
}

/** The steps Settings → HR lists for one checklist. */
export async function checklistTemplate(list: ChecklistList, settings?: { hr?: unknown }): Promise<string[]> {
  const hr = normalizeHrSettings((settings ?? (await getSettingsLean())).hr);
  return list === "onboarding" ? hr.onboardingChecklist : hr.offboardingChecklist;
}

/**
 * Copies Settings → HR's list onto a file, after any steps it already has,
 * in the caller's transaction. Returns how many steps it added.
 */
export async function copyChecklist(tx: Tx, employeeId: string, list: ChecklistList, settings?: { hr?: unknown }): Promise<number> {
  const steps = await checklistTemplate(list, settings);
  if (steps.length === 0) return 0;
  const [last] = await tx
    .select({ position: max(employeeChecklistItems.position) })
    .from(employeeChecklistItems)
    .where(and(eq(employeeChecklistItems.employeeId, employeeId), eq(employeeChecklistItems.list, list)));
  const start = (last?.position ?? -1) + 1;
  await tx.insert(employeeChecklistItems).values(steps.map((label, index) => ({ employeeId, list, label, position: start + index })));
  return steps.length;
}

/** Removes a file's steps of one list (a rehire starts both lists again). */
export async function clearChecklist(tx: Tx, employeeId: string, list: ChecklistList): Promise<void> {
  await tx.delete(employeeChecklistItems).where(and(eq(employeeChecklistItems.employeeId, employeeId), eq(employeeChecklistItems.list, list)));
}

async function itemsOf(executor: Executor, employeeId: string): Promise<ChecklistItemView[]> {
  const rows = await executor
    .select()
    .from(employeeChecklistItems)
    .where(eq(employeeChecklistItems.employeeId, employeeId))
    .orderBy(asc(employeeChecklistItems.list), asc(employeeChecklistItems.position), asc(employeeChecklistItems._id));
  return rows.map(itemView);
}

async function checklistsOf(actor: HrActor, employeeId: string): Promise<EmployeeChecklists> {
  const [items, onboarding, offboarding] = await Promise.all([itemsOf(getDb(), employeeId), checklistTemplate("onboarding"), checklistTemplate("offboarding")]);
  const of = (list: ChecklistList) => items.filter((item) => item.list === list);
  const canTick = hrCan(actor, MANAGE);
  return {
    onboarding: of("onboarding"),
    offboarding: of("offboarding"),
    canStart: {
      onboarding: canTick && onboarding.length > 0 && of("onboarding").length === 0,
      offboarding: canTick && offboarding.length > 0 && of("offboarding").length === 0,
    },
    canTick,
  };
}

/** The file when the actor may see it; 404 otherwise. (Not employees.ts: that file copies the joining list when it makes a file.) */
const visibleEmployee = (actor: Pick<HrActor, "scope">, employeeId: string) => loadPayEmployee(employeeId, actor.scope);

/** An HR file's two checklists, as the viewer may see the file (404 otherwise). */
export async function getEmployeeChecklists(actor: HrActor, employeeId: string): Promise<EmployeeChecklists> {
  const employee = await visibleEmployee(actor, employeeId);
  return checklistsOf(actor, employee._id);
}

/** "Add the checklist": copies Settings → HR's list onto a file that has none of it yet. */
export async function startEmployeeChecklist(actor: HrActor, employeeId: string, list: ChecklistList): Promise<EmployeeChecklists> {
  if (!hrCan(actor, MANAGE)) throw new AuthorizationError("You cannot change HR files");
  const employee = await visibleEmployee(actor, employeeId);
  const added = await withTransaction("hr.checklist.start", async (tx) => {
    const [existing] = await tx
      .select({ _id: employeeChecklistItems._id })
      .from(employeeChecklistItems)
      .where(and(eq(employeeChecklistItems.employeeId, employee._id), eq(employeeChecklistItems.list, list)))
      .limit(1);
    if (existing) throw new ConflictError("This checklist is already on the file");
    return copyChecklist(tx, employee._id, list);
  });
  if (added > 0) {
    await audit(actor.audit, {
      action: "UPDATE",
      resource: "employee",
      resourceId: employee._id,
      resourceName: `${employee.code} ${employee.name}`,
      changes: { after: { checklist: list, steps: added }, fields: ["checklist"], summary: `Added the ${list === "onboarding" ? "joining" : "leaving"} checklist to ${employee.code} ${employee.name}` },
    });
  }
  return checklistsOf(actor, employee._id);
}

/** Ticks a step done, or takes the tick off. */
export async function tickChecklistItem(actor: HrActor, employeeId: string, itemId: string, done: boolean, now = new Date()): Promise<EmployeeChecklists> {
  if (!hrCan(actor, MANAGE)) throw new AuthorizationError("You cannot change HR files");
  const employee = await visibleEmployee(actor, employeeId);
  if (!isValidId(itemId)) throw new NotFoundError("Checklist step");
  const [row] = await getDb()
    .update(employeeChecklistItems)
    .set(done ? { doneAt: now, doneByUserId: actor.id, doneByName: actor.name } : { doneAt: null, doneByUserId: null, doneByName: null })
    .where(
      and(
        eq(employeeChecklistItems._id, itemId),
        eq(employeeChecklistItems.employeeId, employee._id),
        // Ticking twice keeps the first tick's who and when.
        done ? isNull(employeeChecklistItems.doneAt) : sql`${employeeChecklistItems.doneAt} is not null`,
      ),
    )
    .returning();
  if (!row) {
    const [exists] = await getDb()
      .select({ _id: employeeChecklistItems._id })
      .from(employeeChecklistItems)
      .where(and(eq(employeeChecklistItems._id, itemId), eq(employeeChecklistItems.employeeId, employee._id)))
      .limit(1);
    if (!exists) throw new NotFoundError("Checklist step");
    return checklistsOf(actor, employee._id);
  }
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "employee",
    resourceId: employee._id,
    resourceName: `${employee.code} ${employee.name}`,
    changes: {
      after: { checklist: row.list, step: row.label, done },
      fields: ["checklist"],
      summary: `${done ? "Ticked" : "Unticked"} "${row.label}" on the ${row.list === "onboarding" ? "joining" : "leaving"} checklist of ${employee.code} ${employee.name}`,
    },
  });
  return checklistsOf(actor, employee._id);
}

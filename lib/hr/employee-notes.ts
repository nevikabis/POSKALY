import "server-only";

import { and, count, desc, eq } from "drizzle-orm";
import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { hrCan, type HrActor } from "@/lib/hr/hr-actor";
import { loadVisibleEmployee } from "@/lib/hr/employees";
import { noteView, PRIVATE_NOTE_KINDS, visibleNoteKinds, type EmployeeNoteView } from "@/lib/hr/employee-note-store";
import type { EmployeeNoteKind } from "@/lib/hr/hr-values";
import { getDb } from "@/lib/pg/client";
import { employeeNotes } from "@/lib/pg/schema";

/**
 * Notes on a person (docs/HRM_PLAN.md P8): one store, `employee_notes`, behind
 * both the HR file's Notes tab and the Team page's Notes card, so a note is
 * never in one place and missing from the other.
 *
 * - Added, never edited or removed; no cap on how many (the old
 *   `users.note_entries` kept the newest 500 and were copied here by the
 *   hrm_backfill migration).
 * - A note, praise, a warning, or a review with a 1–5 score. Warnings and
 *   reviews are the private tier's: seen and written only with
 *   `hr.view_private`, on either page.
 * - Each note added from the HR file is in the activity log, never its text
 *   (a warning's words are not for everyone who reads the log). The Team
 *   card adds notes as it always has.
 */

/** An HR file's notes, newest first, a page at a time. */
export async function listEmployeeNotes(
  actor: HrActor,
  employeeId: string,
  page: { page: number; limit: number },
): Promise<{ items: EmployeeNoteView[]; total: number; page: number; limit: number }> {
  const employee = await loadVisibleEmployee(actor, employeeId);
  const where = and(eq(employeeNotes.employeeId, employee.id), visibleNoteKinds(actor));
  const db = getDb();
  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(employeeNotes)
      .where(where)
      .orderBy(desc(employeeNotes.createdAt), desc(employeeNotes._id))
      .limit(page.limit)
      .offset((page.page - 1) * page.limit),
    db.select({ total: count() }).from(employeeNotes).where(where),
  ]);
  return { items: rows.map(noteView), total: total?.total ?? 0, page: page.page, limit: page.limit };
}

/** Adds a note to an HR file (`hr.manage_employees`; a warning or a review also `hr.view_private`). */
export async function addEmployeeNote(
  actor: HrActor,
  employeeId: string,
  input: { kind: EmployeeNoteKind; rating?: number | null; body: string },
): Promise<EmployeeNoteView> {
  if (!hrCan(actor, "hr.manage_employees")) throw new AuthorizationError("You cannot add notes to HR files");
  if (PRIVATE_NOTE_KINDS.includes(input.kind) && !hrCan(actor, "hr.view_private")) {
    throw new AuthorizationError("Warnings and reviews take the permission to see personal details");
  }
  const body = input.body.trim();
  if (!body) throw new ValidationError("A note cannot be empty");
  const employee = await loadVisibleEmployee(actor, employeeId);
  const [row] = await getDb()
    .insert(employeeNotes)
    .values({
      employeeId: employee.id,
      kind: input.kind,
      rating: input.kind === "review" ? (input.rating ?? null) : null,
      body,
      byUserId: actor.id,
      byName: actor.name.trim() || "—",
    })
    .returning();
  await audit(actor.audit, {
    action: "CREATE",
    resource: "employeeNote",
    resourceId: row!._id,
    resourceName: `${employee.code} ${employee.name}`,
    changes: {
      after: { employeeId: employee.id, kind: input.kind, ...(input.kind === "review" ? { rating: input.rating } : {}) },
      summary: `Added a ${input.kind} to the HR file of ${employee.code} ${employee.name}`,
    },
  });
  return noteView(row!);
}

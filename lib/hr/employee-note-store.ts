import "server-only";

import { and, desc, eq, notInArray, type SQL } from "drizzle-orm";
import { ValidationError } from "@/lib/api/errors";
import { hrCan, type HrActor } from "@/lib/hr/hr-actor";
import { ensureEmployeeForUser } from "@/lib/hr/employee-core";
import type { EmployeeNoteKind } from "@/lib/hr/hr-values";
import { getDb } from "@/lib/pg/client";
import { employeeNotes, employees, userLocations } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";

/**
 * The one store of notes on a person (docs/HRM_PLAN.md P8), `employee_notes`:
 * what a note looks like on screen and who may read which kind. The HR file's
 * Notes tab (./employee-notes.ts) and the Team page's Notes card
 * (lib/access/team-users.ts) both read and write it through here. Warnings
 * and reviews are the private tier's (`hr.view_private`).
 */

export const PRIVATE_NOTE_KINDS: EmployeeNoteKind[] = ["warning", "review"];

export interface EmployeeNoteView {
  id: string;
  kind: EmployeeNoteKind;
  rating: number | null;
  body: string;
  authorId: string;
  authorName: string;
  createdAt: string;
}

export function noteView(row: typeof employeeNotes.$inferSelect): EmployeeNoteView {
  return {
    id: row._id,
    kind: row.kind,
    rating: row.rating ?? null,
    body: row.body,
    authorId: row.byUserId ?? "",
    authorName: row.byName,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

/** The notes the viewer may read: warnings and reviews only with `hr.view_private`. */
export function visibleNoteKinds(viewer: Pick<HrActor, "isOwner" | "permissions">): SQL | undefined {
  return hrCan(viewer, "hr.view_private") ? undefined : notInArray(employeeNotes.kind, PRIVATE_NOTE_KINDS);
}

// ---------------------------------------------------------------------------
// The Team page's Notes card (lib/access/team-users.ts)

/** The HR file of a login, made now if it has none yet (a login made before its first branch). */
async function fileOfLogin(user: { id: string; name: string; phone?: string | null; jobTitle?: string | null }): Promise<string | null> {
  const [row] = await getDb().select({ _id: employees._id }).from(employees).where(eq(employees.userId, user.id)).limit(1);
  if (row) return row._id;
  const branches = await getDb().select({ locationId: userLocations.locationId }).from(userLocations).where(eq(userLocations.userId, user.id));
  return withTransaction("hr.ensure-employee", (tx) => ensureEmployeeForUser(tx, user, { locationIds: branches.map((branch) => branch.locationId) }));
}

/** A login's notes for the Team card, newest first; warnings and reviews only for a viewer who may read them. */
export async function notesOfLogin(userId: string, viewer: Pick<HrActor, "isOwner" | "permissions">): Promise<EmployeeNoteView[]> {
  const rows = await getDb()
    .select({ note: employeeNotes })
    .from(employeeNotes)
    .innerJoin(employees, eq(employees._id, employeeNotes.employeeId))
    .where(and(eq(employees.userId, userId), visibleNoteKinds(viewer)))
    .orderBy(desc(employeeNotes.createdAt), desc(employeeNotes._id));
  return rows.map((row) => noteView(row.note));
}

/** The Team card's "Add note": a plain note, signed by the actor, on the login's HR file. */
export async function addNoteToLogin(
  user: { id: string; name: string; phone?: string | null; jobTitle?: string | null },
  author: { id: string; name: string },
  body: string,
): Promise<void> {
  const employeeId = await fileOfLogin(user);
  if (!employeeId) throw new ValidationError("Add a branch first: notes are kept on the person's HR file");
  await getDb()
    .insert(employeeNotes)
    .values({ employeeId, kind: "note", body, byUserId: author.id, byName: author.name.trim() || "—" });
}


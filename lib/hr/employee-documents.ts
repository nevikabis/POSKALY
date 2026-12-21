import "server-only";

import { and, asc, count, eq, isNull } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { checkDocumentFile, deleteDocumentFile, documentDownload, storeDocumentFile, type DocumentFile } from "@/lib/hr/employee-document-files";
import { EMPLOYEE_DOCUMENT_LIMIT, type EmployeeDocumentView } from "@/lib/hr/employee-document-rules";
import { loadVisibleEmployee } from "@/lib/hr/employees";
import { hrCan, type HrActor } from "@/lib/hr/hr-actor";
import type { EmployeeDocumentKind } from "@/lib/hr/hr-values";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employeeDocuments } from "@/lib/pg/schema";
import type { PrivateDownload } from "@/lib/storage";

/**
 * An HR file's documents (docs/HRM_PLAN.md P7): the private tier's.
 *
 * - Seen and opened with `hr.view_private`; added, changed and removed with
 *   `hr.manage_employees` too.
 * - At most 20 a file, PDF / PNG / JPG / WebP of 10 MB each, the bytes checked
 *   against the type.
 * - Always found by the file they are on: a document id sent with another
 *   employee's id is a 404, as is one of a file the viewer may not see.
 * - Every action is in the activity log, opening one included; never the
 *   file's contents. A removed document keeps its row (`deleted_at`), its
 *   file goes.
 */

type Document = typeof employeeDocuments.$inferSelect;

function toView(row: Document): EmployeeDocumentView {
  return {
    id: row._id,
    kind: row.kind,
    title: row.title,
    fileName: row.fileName,
    contentType: row.contentType,
    size: row.size,
    expiresOn: row.expiresOn ?? null,
    uploadedBy: row.uploadedByName ?? null,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

function assertSee(actor: HrActor): void {
  if (!hrCan(actor, "hr.view_private")) throw new AuthorizationError("Documents take the permission to see personal details");
}

function assertManage(actor: HrActor): void {
  assertSee(actor);
  if (!hrCan(actor, "hr.manage_employees")) throw new AuthorizationError("You cannot change HR files");
}

async function auditDocument(
  actor: HrActor,
  employee: { id: string; code: string; name: string },
  row: Document,
  action: "CREATE" | "UPDATE" | "DELETE" | "EXPORT",
  summary: string,
  extra: { before?: Record<string, unknown>; after?: Record<string, unknown>; fields?: string[] } = {},
): Promise<void> {
  await audit(actor.audit, {
    action,
    resource: "employeeDocument",
    resourceId: row._id,
    resourceName: `${employee.code} ${employee.name}: ${row.title}`.slice(0, 200),
    changes: { ...extra, summary },
    metadata: { employeeId: employee.id, kind: row.kind },
  });
}

export async function listEmployeeDocuments(actor: HrActor, employeeId: string): Promise<EmployeeDocumentView[]> {
  assertSee(actor);
  const employee = await loadVisibleEmployee(actor, employeeId);
  const rows = await getDb()
    .select()
    .from(employeeDocuments)
    .where(and(eq(employeeDocuments.employeeId, employee.id), isNull(employeeDocuments.deletedAt)))
    .orderBy(asc(employeeDocuments.createdAt), asc(employeeDocuments._id));
  return rows.map(toView);
}

/** Keeps a document on a file: checked, stored privately, then recorded. */
export async function addEmployeeDocument(
  actor: HrActor,
  employeeId: string,
  file: DocumentFile,
  meta: { kind: EmployeeDocumentKind; title: string; expiresOn?: string | null },
): Promise<EmployeeDocumentView> {
  assertManage(actor);
  const employee = await loadVisibleEmployee(actor, employeeId);
  if (employee.erasedAt) throw new ValidationError("This file's personal details were erased");
  const contentType = checkDocumentFile(file);
  const [{ kept }] = await getDb()
    .select({ kept: count() })
    .from(employeeDocuments)
    .where(and(eq(employeeDocuments.employeeId, employee.id), isNull(employeeDocuments.deletedAt)));
  if (kept >= EMPLOYEE_DOCUMENT_LIMIT) throw new ConflictError(`A file keeps at most ${EMPLOYEE_DOCUMENT_LIMIT} documents: remove one first`);

  const key = await storeDocumentFile(file, contentType);
  let row: Document;
  try {
    const [created] = await getDb()
      .insert(employeeDocuments)
      .values({
        employeeId: employee.id,
        kind: meta.kind,
        title: meta.title,
        fileKey: key,
        fileName: file.name.trim().slice(0, 255) || "document",
        contentType,
        size: file.bytes.length,
        expiresOn: meta.expiresOn ?? null,
        uploadedByUserId: actor.id,
        uploadedByName: actor.name,
      })
      .returning();
    row = created!;
  } catch (error) {
    // No row, no way to open the file: do not leave it behind.
    await deleteDocumentFile(key);
    throw error;
  }
  await auditDocument(actor, employee, row, "CREATE", `Added the ${row.kind} document "${row.title}" to ${employee.code} ${employee.name}`, {
    after: { kind: row.kind, title: row.title, expiresOn: row.expiresOn ?? null },
  });
  return toView(row);
}

async function loadDocument(actor: HrActor, employeeId: string, documentId: string) {
  const employee = await loadVisibleEmployee(actor, employeeId);
  if (!isValidId(documentId)) throw new NotFoundError("Document");
  const [row] = await getDb()
    .select()
    .from(employeeDocuments)
    .where(and(eq(employeeDocuments._id, documentId), eq(employeeDocuments.employeeId, employee.id), isNull(employeeDocuments.deletedAt)))
    .limit(1);
  if (!row) throw new NotFoundError("Document");
  return { employee, row };
}

/** Its title, kind or expiry date; a new expiry date warns again (W2-C). */
export async function updateEmployeeDocument(
  actor: HrActor,
  employeeId: string,
  documentId: string,
  input: { kind?: EmployeeDocumentKind; title?: string; expiresOn?: string | null },
): Promise<EmployeeDocumentView> {
  assertManage(actor);
  const { employee, row } = await loadDocument(actor, employeeId, documentId);
  const set: Partial<typeof employeeDocuments.$inferInsert> = {};
  if (input.kind !== undefined && input.kind !== row.kind) set.kind = input.kind;
  if (input.title !== undefined && input.title !== row.title) set.title = input.title;
  if (input.expiresOn !== undefined && (input.expiresOn ?? null) !== (row.expiresOn ?? null)) {
    set.expiresOn = input.expiresOn ?? null;
    set.expiryWarnedFor = null;
  }
  if (Object.keys(set).length === 0) return toView(row);
  const [after] = await getDb().update(employeeDocuments).set(set).where(eq(employeeDocuments._id, row._id)).returning();
  const fields = (["kind", "title", "expiresOn"] as const).filter((key) => key in set);
  await auditDocument(actor, employee, after!, "UPDATE", `Changed the document "${after!.title}" of ${employee.code} ${employee.name}`, {
    before: Object.fromEntries(fields.map((key) => [key, row[key] ?? null])),
    after: Object.fromEntries(fields.map((key) => [key, after![key] ?? null])),
    fields: [...fields],
  });
  return toView(after!);
}

/** Opens one: a five-minute link, found by the file it is on. The activity log notes who opened it. */
export async function openEmployeeDocument(
  actor: HrActor,
  employeeId: string,
  documentId: string,
): Promise<PrivateDownload & { fileName: string; contentType: string }> {
  assertSee(actor);
  const { employee, row } = await loadDocument(actor, employeeId, documentId);
  const download = await documentDownload(row.fileKey, row.fileName);
  await auditDocument(actor, employee, row, "EXPORT", `Opened the document "${row.title}" of ${employee.code} ${employee.name}`);
  return { ...download, fileName: row.fileName, contentType: row.contentType };
}

/** Removes one: the file goes, the row stays for the record. */
export async function removeEmployeeDocument(actor: HrActor, employeeId: string, documentId: string): Promise<void> {
  assertManage(actor);
  const { employee, row } = await loadDocument(actor, employeeId, documentId);
  await getDb().update(employeeDocuments).set({ deletedAt: new Date() }).where(eq(employeeDocuments._id, row._id));
  await deleteDocumentFile(row.fileKey);
  await auditDocument(actor, employee, row, "DELETE", `Removed the document "${row.title}" from ${employee.code} ${employee.name}`, {
    before: { kind: row.kind, title: row.title },
  });
}

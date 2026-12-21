import "server-only";

import { and, asc, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit, createSystemAuditContext, type AuditContext } from "@/lib/audit";
import { deleteDocumentFile } from "@/lib/hr/employee-document-files";
import type { HrActor } from "@/lib/hr/hr-actor";
import { hrOn } from "@/lib/hr/hr-switch";
import { hrDay } from "@/lib/hr/hr-time";
import { businessTimeZone } from "@/lib/hr/hr-time-server";
import {
  confirmsName,
  eraseDueOn,
  ERASED_APPRAISAL_FIELDS,
  ERASED_EMPLOYEE_FIELDS,
  isEraseDue,
  KEPT_DOCUMENT_KINDS,
  PRIVATE_NOTE_KINDS,
  type ErasedEmployeeField,
} from "@/lib/hr/privacy-rules";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import {
  employeeAdvances,
  employeeChecklistItems,
  employeeDocuments,
  employeeGratuityLedger,
  employeeLetters,
  employeeLocations,
  employeeNotes,
  employeePayRates,
  employeePfLedger,
  employees,
  employeeTaxDeclarations,
  employeeTrainings,
  hrAppraisalCycles,
  hrAppraisals,
  hrCandidateEvents,
  hrCandidates,
  hrDepartments,
  hrExpenseClaims,
  hrLeaveLedger,
  hrLeaveRequests,
  hrLeaveTypes,
  hrPayChanges,
  hrShifts,
  hrTimeBreaks,
  hrTaxYears,
  hrTimeEntries,
  hrTrainings,
  ledgerAccounts,
  locations,
  payRunItems,
  payRunLines,
  payRuns,
  users,
} from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Privacy (docs/HRM_PLAN.md P34, §4.13): erasing a former employee's private
 * data, by the `hr-housekeeping` job some years after their employment ended
 * or by the owner at once, and the owner's export of everything HR holds on
 * a person. What an erasure takes and keeps is in lib/hr/privacy-rules.ts.
 *
 * Only the owner erases now or exports: both are the business answering a
 * person's own request (GDPR's rights to erasure and of access), and both
 * reach every tier of the file. The activity log says that it happened,
 * never what was there.
 */

/** What the file's Privacy card shows its viewer. */
export interface EmployeePrivacyStatus {
  /** The owner may erase now (their employment has ended and nothing was erased yet). */
  canErase: boolean;
  /** The owner may download everything held on them. */
  canExport: boolean;
  /** Why erasing is not offered to the owner: still employed, or done already. */
  eraseBlocked: "employed" | "erased" | null;
  erasedAt: string | null;
  /** When the job will erase it, under Settings → HR; null when the setting is off or they are still employed. */
  eraseDueOn: string | null;
  /**
   * They hold records of HRM2's features that an erasure takes or keeps (a tax
   * declaration, an appraisal's comments, a training certificate, a candidate
   * record, a letter): the dialog says so. Never true in a shop that has none.
   */
  hasHrm2Records: boolean;
}

async function loadFile(id: string) {
  if (!isValidId(id)) throw new NotFoundError("Employee");
  const [row] = await getDb().select().from(employees).where(eq(employees._id, id)).limit(1);
  if (!row) throw new NotFoundError("Employee");
  return row;
}

function assertOwner(actor: Pick<HrActor, "isOwner">, what: string): void {
  if (!actor.isOwner) throw new AuthorizationError(`Only the owner can ${what}`);
}

/** Whether someone holds any record of HRM2's features that an erasure takes or keeps (§4.22). */
async function hasHrm2Records(employeeId: string): Promise<boolean> {
  const { rows } = await getDb().execute<{ found: boolean }>(sql`select (
    exists (select 1 from ${employeeTaxDeclarations} where ${employeeTaxDeclarations.employeeId} = ${employeeId})
    or exists (select 1 from ${hrAppraisals} where ${hrAppraisals.employeeId} = ${employeeId} and (${hrAppraisals.selfComment} is not null or ${hrAppraisals.comment} is not null))
    or exists (select 1 from ${employeeTrainings} where ${employeeTrainings.employeeId} = ${employeeId} and ${employeeTrainings.documentId} is not null)
    or exists (select 1 from ${hrCandidates} where ${hrCandidates.employeeId} = ${employeeId} and ${hrCandidates.erasedAt} is null)
    or exists (select 1 from ${employeeLetters} where ${employeeLetters.employeeId} = ${employeeId})
  ) as found`);
  return Boolean(rows[0]?.found);
}

export async function employeePrivacyStatus(actor: HrActor, id: string): Promise<EmployeePrivacyStatus> {
  const file = await loadFile(id);
  const { eraseAfterYears } = normalizeHrSettings((await getSettingsLean()).hr);
  const eraseBlocked = file.erasedAt ? "erased" : file.status !== "ended" || !file.endDate ? "employed" : null;
  return {
    canErase: actor.isOwner && eraseBlocked === null,
    canExport: actor.isOwner,
    eraseBlocked,
    erasedAt: file.erasedAt ? file.erasedAt.toISOString() : null,
    eraseDueOn: !file.erasedAt && file.status === "ended" && file.endDate && eraseAfterYears !== null ? eraseDueOn(file.endDate, eraseAfterYears) : null,
    hasHrm2Records: actor.isOwner && eraseBlocked === null ? await hasHrm2Records(file._id) : false,
  };
}

export interface ErasureResult {
  employeeId: string;
  erasedAt: string;
  /** The documents removed, their files from storage too. */
  documents: number;
  /** The private notes deleted. */
  notes: number;
  /** The tax declarations deleted (HRM2, §4.22). */
  taxDeclarations: number;
  /** The appraisals whose words were emptied (HRM2, §4.22). */
  appraisals: number;
}

/**
 * Erases one file's private data in one transaction (see lib/hr/privacy-rules.ts),
 * then removes the stored files. Null when it was erased already: a second
 * run, by the job or a person, does nothing.
 */
async function erasePrivateData(employeeId: string, now: Date): Promise<(ErasureResult & { name: string; code: string }) | null> {
  const outcome = await withTransaction("hr.privacy.erase", async (tx) => {
    const cleared = Object.fromEntries(ERASED_EMPLOYEE_FIELDS.map((field) => [field, null])) as Record<ErasedEmployeeField, null>;
    const [file] = await tx
      .update(employees)
      .set({ ...cleared, erasedAt: now, version: sql`${employees.version} + 1` })
      .where(and(eq(employees._id, employeeId), isNull(employees.erasedAt)))
      .returning({ _id: employees._id, name: employees.name, code: employees.code });
    if (!file) return null;
    // Every document but the letters the business issued (§4.22): papers, certificates, tax proofs.
    const documents = await tx
      .update(employeeDocuments)
      .set({ deletedAt: now })
      .where(and(eq(employeeDocuments.employeeId, employeeId), isNull(employeeDocuments.deletedAt), notInArray(employeeDocuments.kind, [...KEPT_DOCUMENT_KINDS])))
      .returning({ fileKey: employeeDocuments.fileKey });
    const notes = await tx
      .delete(employeeNotes)
      .where(and(eq(employeeNotes.employeeId, employeeId), inArray(employeeNotes.kind, [...PRIVATE_NOTE_KINDS])))
      .returning({ _id: employeeNotes._id });
    const leaveDocuments = await tx
      .update(hrLeaveRequests)
      .set({ document: null })
      .where(and(eq(hrLeaveRequests.employeeId, employeeId), isNotNull(hrLeaveRequests.document)))
      .returning({ _id: hrLeaveRequests._id });
    // The bank details a line kept at approval go; its amounts stay.
    await tx.update(payRunLines).set({ bank: null }).where(and(eq(payRunLines.employeeId, employeeId), isNotNull(payRunLines.bank)));
    // HRM2 (§4.22): the tax declarations go; the tax kept from their pay stays on the payslips.
    const declarations = await tx
      .delete(employeeTaxDeclarations)
      .where(eq(employeeTaxDeclarations.employeeId, employeeId))
      .returning({ _id: employeeTaxDeclarations._id });
    // The words of their appraisals go, theirs and their reviewer's; the scores stay.
    const emptied = Object.fromEntries(ERASED_APPRAISAL_FIELDS.map((field) => [field, null])) as Record<(typeof ERASED_APPRAISAL_FIELDS)[number], null>;
    const appraisals = await tx
      .update(hrAppraisals)
      .set({ ...emptied, updatedAt: now })
      .where(and(eq(hrAppraisals.employeeId, employeeId), or(isNotNull(hrAppraisals.selfComment), isNotNull(hrAppraisals.comment))))
      .returning({ _id: hrAppraisals._id });
    // A training's certificate went with the documents; the record that they did it stays.
    await tx.update(employeeTrainings).set({ documentId: null }).where(and(eq(employeeTrainings.employeeId, employeeId), isNotNull(employeeTrainings.documentId)));
    // Hired through recruitment: the candidate record keeps only the name, as a rejected candidate's erasure does.
    const candidates = await tx
      .select({ _id: hrCandidates._id, cv: hrCandidates.cvDocument })
      .from(hrCandidates)
      .where(and(eq(hrCandidates.employeeId, employeeId), isNull(hrCandidates.erasedAt)))
      .for("update");
    if (candidates.length) {
      const ids = candidates.map((row) => row._id);
      await tx
        .update(hrCandidates)
        .set({ phone: null, email: null, source: null, rating: null, cvDocument: null, rejectedReason: null, erasedAt: now, version: sql`${hrCandidates.version} + 1`, updatedAt: now })
        .where(inArray(hrCandidates._id, ids));
      await tx.update(hrCandidateEvents).set({ note: null, scores: null }).where(inArray(hrCandidateEvents.candidateId, ids));
    }
    const cvKeys = candidates.flatMap((row) => (row.cv?.key ? [row.cv.key] : []));
    return {
      file,
      keys: [...new Set([...documents.map((row) => row.fileKey), ...cvKeys])],
      documents: documents.length,
      notes: notes.length,
      leaveDocuments: leaveDocuments.length,
      taxDeclarations: declarations.length,
      appraisals: appraisals.length,
    };
  });
  if (!outcome) return null;
  for (const key of outcome.keys) await deleteDocumentFile(key);
  return {
    employeeId,
    name: outcome.file.name,
    code: outcome.file.code,
    erasedAt: now.toISOString(),
    documents: outcome.documents,
    notes: outcome.notes,
    taxDeclarations: outcome.taxDeclarations,
    appraisals: outcome.appraisals,
  };
}

/** What went, counted for the activity log: never a value. */
function removed(result: ErasureResult): string {
  const parts = [`${result.documents} document(s)`, `${result.notes} private note(s)`];
  if (result.taxDeclarations) parts.push(`${result.taxDeclarations} tax declaration(s)`);
  if (result.appraisals) parts.push(`the comments of ${result.appraisals} appraisal(s)`);
  return parts.length === 2 ? parts.join(" and ") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

async function auditErasure(context: AuditContext, result: ErasureResult & { name: string; code: string }, by: "owner" | "retention"): Promise<void> {
  // P34: that it happened and what kinds of data went, never a value.
  await audit(context, {
    action: "DELETE",
    resource: "employee",
    resourceId: result.employeeId,
    resourceName: `${result.name} (${result.code})`,
    changes: {
      fields: [...ERASED_EMPLOYEE_FIELDS],
      summary:
        by === "owner"
          ? `Erased the personal details of ${result.name} (${result.code}) at the owner's request: ${removed(result)} removed; hours, pay history and letters kept`
          : `Erased the personal details of ${result.name} (${result.code}) under Settings → HR "Erase private data after": ${removed(result)} removed; hours, pay history and letters kept`,
    },
    metadata: { erasure: by, documents: result.documents, notes: result.notes, taxDeclarations: result.taxDeclarations, appraisals: result.appraisals },
  });
}

/**
 * "Erase now" (P34): the owner, typing the person's name, erases a former
 * employee's private data at once. Refused for someone still employed (their
 * pay needs the bank details) and for a file erased already.
 */
export async function eraseEmployeeNow(actor: HrActor, id: string, input: { confirmName: string }, now = new Date()): Promise<ErasureResult> {
  assertOwner(actor, "erase personal details");
  const file = await loadFile(id);
  if (file.erasedAt) throw new ConflictError("This file's personal details were erased already");
  if (file.status !== "ended" || !file.endDate) throw new ConflictError("End their employment first: someone still employed needs these details to be paid");
  if (!confirmsName(input.confirmName, file.name)) throw new ValidationError({ confirmName: ["Type their name exactly as on the file"] });
  const result = await erasePrivateData(file._id, now);
  if (!result) throw new ConflictError("This file's personal details were erased already");
  await auditErasure(actor.audit, result, "owner");
  const { name: _name, code: _code, ...rest } = result;
  return rest;
}

/**
 * The `hr-housekeeping` job's work: every former employee whose employment
 * ended longer ago than Settings → HR "Erase private data after" years, not
 * erased yet. Nothing while HR is off (P37) or the setting is off.
 */
export async function eraseDueEmployees(now = new Date()): Promise<{ erased: number }> {
  const stored = await getSettingsLean();
  if (!(await hrOn(stored))) return { erased: 0 };
  const { eraseAfterYears } = normalizeHrSettings(stored.hr);
  if (eraseAfterYears === null) return { erased: 0 };
  const today = hrDay(now, await businessTimeZone(stored));
  const ended = await getDb()
    .select({ _id: employees._id, status: employees.status, endDate: employees.endDate, erasedAt: employees.erasedAt })
    .from(employees)
    .where(and(eq(employees.status, "ended"), isNotNull(employees.endDate), isNull(employees.erasedAt)))
    .orderBy(asc(employees.endDate), asc(employees._id));
  let erased = 0;
  for (const file of ended) {
    if (!isEraseDue(file, eraseAfterYears, today)) continue;
    const result = await erasePrivateData(file._id, now);
    if (!result) continue;
    erased += 1;
    await auditErasure(createSystemAuditContext(), result, "retention");
  }
  return { erased };
}

// ---------------------------------------------------------------------------
// The export

const iso = (value: Date | null | undefined) => (value ? value.toISOString() : null);

/**
 * Everything HR holds on a person, as one JSON document (P34, §4.13): the
 * file with every tier, their branches, shifts, hours, leave, payslips in
 * summary, pay rates, advances, notes (private ones too), documents (the
 * list, not the files) and checklist. HRM2 (docs/HRM2_PLAN.md §4.22) adds
 * their provident fund and gratuity ledgers, their income tax (declarations
 * and what each payslip kept back), the letters issued to them (the words as
 * sent), their appraisals (scores and comments), trainings, expense claims
 * and pay changes. Never the PIN's hash.
 */
export async function employeeDataExport(actor: HrActor, id: string, now = new Date()) {
  assertOwner(actor, "export a person's data");
  const file = await loadFile(id);
  const db = getDb();
  const [department, manager, login] = await Promise.all([
    file.departmentId ? db.select({ name: hrDepartments.name }).from(hrDepartments).where(eq(hrDepartments._id, file.departmentId)).limit(1) : [],
    file.managerId ? db.select({ name: employees.name, code: employees.code }).from(employees).where(eq(employees._id, file.managerId)).limit(1) : [],
    file.userId ? db.select({ email: users.email, name: users.name }).from(users).where(eq(users.id, file.userId)).limit(1) : [],
  ]);
  const branchRows = await db.select({ locationId: employeeLocations.locationId }).from(employeeLocations).where(eq(employeeLocations.employeeId, file._id));
  const branchIds = [file.homeLocationId, ...branchRows.map((row) => row.locationId)];
  const branchNames = new Map(
    (await db.select({ _id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, branchIds))).map((row) => [row._id, row.name]),
  );

  const [shifts, entries, requests, ledger, lines, rates, advances, notes, documents, checklist] = await Promise.all([
    db
      .select()
      .from(hrShifts)
      .where(and(eq(hrShifts.employeeId, file._id), ne(hrShifts.status, "draft")))
      .orderBy(asc(hrShifts.startsAt)),
    db.select().from(hrTimeEntries).where(eq(hrTimeEntries.employeeId, file._id)).orderBy(asc(hrTimeEntries.clockInAt)),
    db
      .select({ request: hrLeaveRequests, typeName: hrLeaveTypes.name })
      .from(hrLeaveRequests)
      .innerJoin(hrLeaveTypes, eq(hrLeaveTypes._id, hrLeaveRequests.leaveTypeId))
      .where(eq(hrLeaveRequests.employeeId, file._id))
      .orderBy(asc(hrLeaveRequests.fromDay)),
    db
      .select({ entry: hrLeaveLedger, typeName: hrLeaveTypes.name })
      .from(hrLeaveLedger)
      .innerJoin(hrLeaveTypes, eq(hrLeaveTypes._id, hrLeaveLedger.leaveTypeId))
      .where(eq(hrLeaveLedger.employeeId, file._id))
      .orderBy(asc(hrLeaveLedger.createdAt)),
    db
      .select({ line: payRunLines, number: payRuns.number, kind: payRuns.kind, title: payRuns.title, periodStart: payRuns.periodStart, periodEnd: payRuns.periodEnd, payDay: payRuns.payDay, runStatus: payRuns.status })
      .from(payRunLines)
      .innerJoin(payRuns, eq(payRuns._id, payRunLines.payRunId))
      .where(and(eq(payRunLines.employeeId, file._id), eq(payRunLines.active, true), inArray(payRuns.status, ["approved", "part_paid", "paid"])))
      .orderBy(asc(payRuns.periodStart)),
    db.select().from(employeePayRates).where(eq(employeePayRates.employeeId, file._id)).orderBy(asc(employeePayRates.effectiveFrom)),
    db.select().from(employeeAdvances).where(eq(employeeAdvances.employeeId, file._id)).orderBy(asc(employeeAdvances.day)),
    db.select().from(employeeNotes).where(eq(employeeNotes.employeeId, file._id)).orderBy(asc(employeeNotes.createdAt)),
    db.select().from(employeeDocuments).where(eq(employeeDocuments.employeeId, file._id)).orderBy(asc(employeeDocuments.createdAt)),
    db
      .select()
      .from(employeeChecklistItems)
      .where(eq(employeeChecklistItems.employeeId, file._id))
      .orderBy(asc(employeeChecklistItems.list), asc(employeeChecklistItems.position)),
  ]);
  const settled = ["approved", "part_paid", "paid"] as const;
  const [pfLedger, gratuityLedger, declarations, taxKept, letters, appraisals, trainings, claims, payChanges] = await Promise.all([
    db.select().from(employeePfLedger).where(eq(employeePfLedger.employeeId, file._id)).orderBy(asc(employeePfLedger.day), asc(employeePfLedger.createdAt)),
    db.select().from(employeeGratuityLedger).where(eq(employeeGratuityLedger.employeeId, file._id)).orderBy(asc(employeeGratuityLedger.day), asc(employeeGratuityLedger.createdAt)),
    db
      .select({ declaration: employeeTaxDeclarations, yearName: hrTaxYears.name })
      .from(employeeTaxDeclarations)
      .innerJoin(hrTaxYears, eq(hrTaxYears._id, employeeTaxDeclarations.taxYearId))
      .where(eq(employeeTaxDeclarations.employeeId, file._id))
      .orderBy(asc(hrTaxYears.fromDay), asc(employeeTaxDeclarations.createdAt)),
    db
      .select({ number: payRuns.number, payDay: payRuns.payDay, amount: payRunItems.amount })
      .from(payRunItems)
      .innerJoin(payRunLines, eq(payRunLines._id, payRunItems.payRunLineId))
      .innerJoin(payRuns, eq(payRuns._id, payRunLines.payRunId))
      .where(and(eq(payRunLines.employeeId, file._id), eq(payRunLines.active, true), eq(payRunItems.kind, "tax"), inArray(payRuns.status, [...settled])))
      .orderBy(asc(payRuns.periodStart), asc(payRuns.number)),
    db.select().from(employeeLetters).where(eq(employeeLetters.employeeId, file._id)).orderBy(asc(employeeLetters.createdAt)),
    db
      .select({ appraisal: hrAppraisals, cycleName: hrAppraisalCycles.name, fromDay: hrAppraisalCycles.fromDay, toDay: hrAppraisalCycles.toDay })
      .from(hrAppraisals)
      .innerJoin(hrAppraisalCycles, eq(hrAppraisalCycles._id, hrAppraisals.cycleId))
      .where(eq(hrAppraisals.employeeId, file._id))
      .orderBy(asc(hrAppraisalCycles.fromDay)),
    db
      .select({ record: employeeTrainings, trainingName: hrTrainings.name })
      .from(employeeTrainings)
      .innerJoin(hrTrainings, eq(hrTrainings._id, employeeTrainings.trainingId))
      .where(eq(employeeTrainings.employeeId, file._id))
      .orderBy(asc(employeeTrainings.doneOn)),
    db
      .select({ claim: hrExpenseClaims, category: ledgerAccounts.name })
      .from(hrExpenseClaims)
      .innerJoin(ledgerAccounts, eq(ledgerAccounts._id, hrExpenseClaims.categoryAccountId))
      .where(eq(hrExpenseClaims.employeeId, file._id))
      .orderBy(asc(hrExpenseClaims.day), asc(hrExpenseClaims.number)),
    db.select().from(hrPayChanges).where(eq(hrPayChanges.employeeId, file._id)).orderBy(asc(hrPayChanges.effectiveFrom), asc(hrPayChanges.createdAt)),
  ]);
  const breaks = entries.length
    ? await db
        .select()
        .from(hrTimeBreaks)
        .where(inArray(hrTimeBreaks.timeEntryId, entries.map((entry) => entry._id)))
        .orderBy(asc(hrTimeBreaks.startsAt))
    : [];

  const data = {
    exportedAt: now.toISOString(),
    employee: {
      id: file._id,
      code: file.code,
      name: file.name,
      legalGivenName: file.legalGivenName,
      legalFamilyName: file.legalFamilyName,
      phone: file.phone,
      email: file.email,
      login: login[0] ? { email: login[0].email, name: login[0].name } : null,
      jobTitle: file.jobTitle,
      department: department[0]?.name ?? null,
      reportsTo: manager[0] ? { name: manager[0].name, code: manager[0].code } : null,
      employmentType: file.employmentType,
      status: file.status,
      hireDate: file.hireDate,
      endDate: file.endDate,
      endReason: file.endReason,
      endNote: file.endNote,
      payFrequency: file.payFrequency,
      workDays: file.workDays,
      overtimeEligible: file.overtimeEligible,
      clockPinSet: Boolean(file.pinSetAt),
      emergencyContact: { name: file.emergencyName, phone: file.emergencyPhone, relation: file.emergencyRelation },
      dateOfBirth: file.dateOfBirth,
      address: file.address,
      nationalId: file.nationalId,
      bank: { accountName: file.bankAccountName, bankName: file.bankName, accountNumber: file.bankAccountNumber, routing: file.bankRouting },
      taxId: file.taxId,
      erasedAt: iso(file.erasedAt),
      createdAt: iso(file.createdAt),
    },
    branches: branchIds.map((branchId, index) => ({ id: branchId, name: branchNames.get(branchId) ?? null, home: index === 0 })),
    shifts: shifts.map((shift) => ({
      day: shift.day,
      branch: branchNames.get(shift.locationId) ?? shift.locationId,
      startsAt: iso(shift.startsAt),
      endsAt: iso(shift.endsAt),
      breakMinutes: shift.breakMinutes,
      label: shift.label,
      status: shift.status,
    })),
    timeEntries: entries.map((entry) => ({
      day: entry.day,
      branch: branchNames.get(entry.locationId) ?? entry.locationId,
      clockInAt: iso(entry.clockInAt),
      clockOutAt: iso(entry.clockOutAt),
      status: entry.status,
      inSource: entry.inSource,
      outSource: entry.outSource,
      unconfirmed: entry.unconfirmed,
      edited: entry.edited,
      note: entry.note,
      approvedAt: iso(entry.approvedAt),
      breaks: breaks.filter((row) => row.timeEntryId === entry._id).map((row) => ({ startsAt: iso(row.startsAt), endsAt: iso(row.endsAt) })),
    })),
    leave: {
      requests: requests.map(({ request, typeName }) => ({
        type: typeName,
        fromDay: request.fromDay,
        toDay: request.toDay,
        days: Number(request.days),
        reason: request.reason,
        status: request.status,
        decidedAt: iso(request.decidedAt),
        decisionNote: request.decisionNote,
        document: request.document ? request.document.name : null,
      })),
      ledger: ledger.map(({ entry, typeName }) => ({
        type: typeName,
        leaveYear: entry.leaveYear,
        days: Number(entry.days),
        kind: entry.kind,
        note: entry.note,
        at: iso(entry.createdAt),
      })),
    },
    payslips: lines.map((row) => ({
      payRun: row.number,
      kind: row.kind,
      title: row.title,
      periodStart: row.periodStart,
      periodEnd: row.periodEnd,
      payDay: row.payDay,
      status: row.line.status,
      gross: row.line.gross,
      deductions: row.line.deductions,
      net: row.line.net,
      paid: row.line.paid,
    })),
    payRates: rates.map((rate) => ({ effectiveFrom: rate.effectiveFrom, payType: rate.payType, amount: rate.amount, overtimeHourlyRate: rate.overtimeHourlyRate, note: rate.note })),
    advances: advances.map((advance) => ({
      number: advance.number,
      day: advance.day,
      amount: advance.amount,
      recovered: advance.recovered,
      writtenOff: advance.writtenOff,
      status: advance.status,
      note: advance.note,
    })),
    notes: notes.map((note) => ({ kind: note.kind, rating: note.rating, body: note.body, by: note.byName, at: iso(note.createdAt) })),
    documents: documents.map((document) => ({
      kind: document.kind,
      title: document.title,
      fileName: document.fileName,
      contentType: document.contentType,
      size: document.size,
      expiresOn: document.expiresOn,
      uploadedAt: iso(document.createdAt),
      deletedAt: iso(document.deletedAt),
    })),
    checklist: checklist.map((item) => ({ list: item.list, label: item.label, doneAt: iso(item.doneAt), doneBy: item.doneByName })),
    providentFund: pfLedger.map((entry) => ({ day: entry.day, kind: entry.kind, amount: entry.amount, note: entry.note })),
    gratuity: gratuityLedger.map((entry) => ({ day: entry.day, kind: entry.kind, amount: entry.amount, note: entry.note })),
    incomeTax: {
      declarations: declarations.map(({ declaration, yearName }) => ({ taxYear: yearName, kind: declaration.kind, name: declaration.name, amount: declaration.amount })),
      keptFromPay: taxKept.map((row) => ({ payRun: row.number, payDay: row.payDay, amount: row.amount })),
    },
    letters: letters.map((letter) => ({ number: letter.number, title: letter.title, text: letter.rendered, issuedAt: iso(letter.createdAt), issuedBy: letter.issuedByName })),
    appraisals: appraisals.map(({ appraisal, cycleName, fromDay, toDay }) => ({
      cycle: cycleName,
      fromDay,
      toDay,
      status: appraisal.status,
      selfScores: appraisal.selfScores,
      selfComment: appraisal.selfComment,
      scores: appraisal.scores,
      comment: appraisal.comment,
      finalScore: appraisal.finalScore,
      acknowledgedAt: iso(appraisal.acknowledgedAt),
    })),
    trainings: trainings.map(({ record, trainingName }) => ({ training: trainingName, doneOn: record.doneOn, expiresOn: record.expiresOn, note: record.note, certificate: record.documentId !== null })),
    expenseClaims: claims.map(({ claim, category }) => ({
      number: claim.number,
      day: claim.day,
      category,
      amount: claim.amount,
      description: claim.description,
      receipt: claim.receipt ? claim.receipt.name : null,
      status: claim.status,
      paidVia: claim.payVia,
      decidedAt: iso(claim.decidedAt),
    })),
    payChanges: payChanges.map((change) => ({
      effectiveFrom: change.effectiveFrom,
      payType: change.payType,
      from: change.fromAmount,
      to: change.toAmount,
      reason: change.reason,
      status: change.status,
      decidedAt: iso(change.decidedAt),
    })),
  };

  await audit(actor.audit, {
    action: "EXPORT",
    resource: "employee",
    resourceId: file._id,
    resourceName: `${file.name} (${file.code})`,
    changes: { summary: `Exported everything HR holds on ${file.name} (${file.code}) as a file, at the owner's request` },
    metadata: { format: "json" },
  });
  return data;
}

export type EmployeeDataExport = Awaited<ReturnType<typeof employeeDataExport>>;

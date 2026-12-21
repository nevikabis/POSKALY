import "server-only";

import { and, asc, count, desc, eq, inArray, lte, type SQL } from "drizzle-orm";
import * as z from "zod";
import { ApiError, AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { isDuplicateKey } from "@/lib/accounting/money-docs";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { businessDay } from "@/lib/dates/business-time";
import { printHtmlToPdf, PdfUnavailableError } from "@/lib/exports/chrome-pdf";
import { formatDay } from "@/lib/exports/report-html";
import { deleteDocumentFile, documentDownload, storeDocumentFile } from "@/lib/hr/employee-document-files";
import { employeeOfUser } from "@/lib/hr/employee-core";
import { loadVisibleEmployee } from "@/lib/hr/employees";
import { hrCan, type HrActor } from "@/lib/hr/hr-actor";
import { LETTER_KINDS, type LetterKind } from "@/lib/hr/hr-values";
import { branchTimeZone } from "@/lib/hr/hr-time-server";
import {
  LETTER_BODY_MAX,
  LETTER_NAME_MAX,
  LETTER_TITLE_MAX,
  SAMPLE_LETTER_TEMPLATES,
  fillLetter,
  letterHtml,
  templateNeedsPay,
  unknownPlaceholders,
  type LetterValues,
} from "@/lib/hr/letter-rules";
import { itemActiveOn, rateOn } from "@/lib/hr/pay-rules";
import { isValidId } from "@/lib/ids";
import { formatCurrency, quantizeToCurrency } from "@/lib/intl/money";
import { dispatchNotification } from "@/lib/notifications/dispatch";
import { notificationTranslator } from "@/lib/notifications/notification-text";
import { getDb } from "@/lib/pg/client";
import {
  employeeDocuments,
  employeeLetters,
  employeePayItems,
  employeePayRates,
  employees,
  hrDepartments,
  hrLetterTemplates,
  hrPayChanges,
  users,
} from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";
import type { PrivateDownload } from "@/lib/storage";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";

/**
 * HR letters (docs/HRM2_PLAN.md §4.12, Q22), while Settings → HR switches them on.
 *
 * - **Templates** (`hr_letter_templates`): a name, a kind and the wording,
 *   with `{{employee.name}}` blanks (lib/hr/letter-rules.ts). One naming pay
 *   is `needs_pay`. A template is switched off rather than deleted, so a
 *   letter always knows what it was made from. Five English samples come
 *   switched off, made the first time the list is read.
 * - **A letter** is a template filled in for one person, its wording
 *   changeable for that once, then issued: an LTR- number, the words kept as
 *   they were (`employee_letters.rendered`), and the PDF (Chromium, as the
 *   payslip) filed on the HR file as a `letter` document in private
 *   storage. Without Chromium the letter is kept without a PDF and printed
 *   from the browser's print frame instead.
 * - The person hears in the bell and finds it on My work → Letters.
 *
 * Who: `hr.manage_letters` keeps the templates and issues letters; a
 * template naming pay, and opening a letter made from one, needs
 * `hr.view_pay` too. The activity log carries the number and the title,
 * never the wording (it may hold pay).
 */

const MANAGE = "hr.manage_letters";
const VIEW_PAY = "hr.view_pay";
/** The bell only: a letter has no Settings → Notifications row. */
const IN_APP_ONLY = { inApp: true, email: false, sms: false } as const;
/** A file lists this many letters at most, newest first. */
const LIST_LIMIT = 200;

export const LetterTemplateSchema = z.object({
  name: z.string().trim().min(1, "Give the template a name").max(LETTER_NAME_MAX),
  kind: z.enum(LETTER_KINDS),
  body: z.string().trim().min(1, "Write the letter").max(LETTER_BODY_MAX),
  isActive: z.boolean().default(true),
});
export const LetterTemplateUpdateSchema = LetterTemplateSchema.partial();
export type LetterTemplateInput = z.input<typeof LetterTemplateSchema>;
export type LetterTemplateUpdate = z.infer<typeof LetterTemplateUpdateSchema>;

export const LetterPreviewSchema = z.object({ templateId: z.string().min(1) });

export const IssueLetterSchema = z.object({
  templateId: z.string().min(1),
  title: z.string().trim().min(1).max(LETTER_TITLE_MAX).optional(),
  /** The wording changed for this letter only; the template's otherwise. */
  body: z.string().trim().min(1).max(LETTER_BODY_MAX).optional(),
});
export type IssueLetterInput = z.infer<typeof IssueLetterSchema> & { requestKey?: string };

export interface LetterTemplateView {
  id: string;
  name: string;
  kind: LetterKind;
  body: string;
  needsPay: boolean;
  isActive: boolean;
  /** One of the samples posify ships, not changed yet. */
  sample: boolean;
  updatedAt: string;
}

export interface LetterView {
  id: string;
  number: string;
  title: string;
  templateId: string | null;
  /** Made from a template naming pay: opening it needs `hr.view_pay`. */
  needsPay: boolean;
  /** A PDF is filed; without one the letter prints from the browser. */
  hasPdf: boolean;
  issuedBy: string | null;
  createdAt: string;
}

export interface IssuedLetter {
  letter: LetterView;
  /** False when the server has no Chromium: the letter is kept, and printed from the browser. */
  pdf: boolean;
}

function assertManage(actor: Pick<HrActor, "isOwner" | "permissions">): void {
  if (!hrCan(actor, MANAGE)) throw new AuthorizationError("Letters take the permission to manage letters");
}

function assertPay(actor: Pick<HrActor, "isOwner" | "permissions">): void {
  if (!hrCan(actor, VIEW_PAY)) throw new AuthorizationError("This letter shows pay: it takes the permission to see pay");
}

function bodyProblems(body: string): void {
  const unknown = unknownPlaceholders(body);
  if (unknown.length > 0) throw new ValidationError({ body: [`Unknown blanks: ${unknown.map((name) => `{{${name}}}`).join(", ")}`] });
}

// ---------------------------------------------------------------------------
// Templates

type TemplateRow = typeof hrLetterTemplates.$inferSelect;
const SAMPLES = new Map(SAMPLE_LETTER_TEMPLATES.map((sample) => [sample.id, sample]));

function templateView(row: TemplateRow): LetterTemplateView {
  const sample = SAMPLES.get(row._id);
  return {
    id: row._id,
    name: row.name,
    kind: row.kind,
    body: row.body,
    needsPay: row.needsPay,
    isActive: row.isActive,
    sample: Boolean(sample && sample.body === row.body && sample.name === row.name),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

/**
 * The five samples, made once (§4.12): only into an empty list, under fixed
 * ids, so two first readers make them once and a list the owner has started
 * is never added to.
 */
async function ensureSampleTemplates(): Promise<void> {
  const [{ total }] = await getDb().select({ total: count() }).from(hrLetterTemplates);
  if (total > 0) return;
  await getDb()
    .insert(hrLetterTemplates)
    .values(
      SAMPLE_LETTER_TEMPLATES.map((sample) => ({
        _id: sample.id,
        name: sample.name,
        kind: sample.kind,
        body: sample.body,
        needsPay: templateNeedsPay(sample.body),
        isActive: false,
      })),
    )
    .onConflictDoNothing({ target: hrLetterTemplates._id });
}

/** Every template, switched on first, then by name; or only those switched on, for issuing. */
export async function listLetterTemplates(actor: HrActor, options: { activeOnly?: boolean } = {}): Promise<LetterTemplateView[]> {
  assertManage(actor);
  await ensureSampleTemplates();
  const rows = await getDb()
    .select()
    .from(hrLetterTemplates)
    .where(options.activeOnly ? eq(hrLetterTemplates.isActive, true) : undefined)
    .orderBy(desc(hrLetterTemplates.isActive), asc(hrLetterTemplates.name), asc(hrLetterTemplates._id));
  return rows.map(templateView);
}

async function loadTemplate(id: string): Promise<TemplateRow> {
  if (!isValidId(id)) throw new NotFoundError("Letter template");
  const [row] = await getDb().select().from(hrLetterTemplates).where(eq(hrLetterTemplates._id, id)).limit(1);
  if (!row) throw new NotFoundError("Letter template");
  return row;
}

export async function createLetterTemplate(actor: HrActor, input: LetterTemplateInput): Promise<LetterTemplateView> {
  assertManage(actor);
  const data = LetterTemplateSchema.parse(input);
  bodyProblems(data.body);
  const [row] = await getDb()
    .insert(hrLetterTemplates)
    .values({ name: data.name, kind: data.kind, body: data.body, needsPay: templateNeedsPay(data.body), isActive: data.isActive })
    .returning();
  await audit(actor.audit, {
    action: "CREATE",
    resource: "letterTemplate",
    resourceId: row!._id,
    resourceName: row!.name,
    changes: { after: { name: row!.name, kind: row!.kind, needsPay: row!.needsPay, isActive: row!.isActive }, summary: `Added the letter template "${row!.name}"` },
  });
  return templateView(row!);
}

export async function updateLetterTemplate(actor: HrActor, id: string, input: LetterTemplateUpdate): Promise<LetterTemplateView> {
  assertManage(actor);
  const before = await loadTemplate(id);
  const set: Partial<typeof hrLetterTemplates.$inferInsert> = {};
  if (input.name !== undefined && input.name !== before.name) set.name = input.name;
  if (input.kind !== undefined && input.kind !== before.kind) set.kind = input.kind;
  if (input.isActive !== undefined && input.isActive !== before.isActive) set.isActive = input.isActive;
  if (input.body !== undefined && input.body !== before.body) {
    bodyProblems(input.body);
    set.body = input.body;
    set.needsPay = templateNeedsPay(input.body);
  }
  if (Object.keys(set).length === 0) return templateView(before);
  const [after] = await getDb()
    .update(hrLetterTemplates)
    .set({ ...set, updatedAt: new Date() })
    .where(eq(hrLetterTemplates._id, before._id))
    .returning();
  // The wording is not logged, only that it changed.
  const fields = Object.keys(set).filter((key) => key !== "needsPay");
  const pick = (row: TemplateRow) => ({ name: row.name, kind: row.kind, isActive: row.isActive, needsPay: row.needsPay });
  await audit(actor.audit, {
    action: set.isActive !== undefined && fields.length === 1 ? "STATUS_CHANGE" : "UPDATE",
    resource: "letterTemplate",
    resourceId: after!._id,
    resourceName: after!.name,
    changes: {
      before: pick(before),
      after: pick(after!),
      fields,
      summary:
        set.isActive === undefined || fields.length > 1
          ? `Changed the letter template "${after!.name}"`
          : `${after!.isActive ? "Switched on" : "Switched off"} the letter template "${after!.name}"`,
    },
  });
  return templateView(after!);
}

// ---------------------------------------------------------------------------
// Filling a template in

interface LetterContext {
  settings: ISettingsData;
  locale: string;
  direction: "ltr" | "rtl";
  business: string;
  address: string;
}

async function letterContext(): Promise<LetterContext> {
  const settings = await getSettingsLean();
  const t = notificationTranslator(settings.general?.defaultLanguage);
  return {
    settings,
    locale: t.locale,
    direction: t.direction,
    business: settings.general?.storeName?.trim() || "",
    address: settings.general?.storeAddress?.trim() || "",
  };
}

/**
 * The values of one person's letter, worded in the business's language:
 * their file, today on their branch's clock, and with `withPay` their rate
 * today, their gross (the rate and the earning lines on it) and their latest
 * pay change approved. A blank whose value is missing prints blank.
 */
export async function letterValues(employeeId: string, context: LetterContext, options: { withPay: boolean; now?: Date }): Promise<LetterValues> {
  const [person] = await getDb()
    .select({
      name: employees.name,
      code: employees.code,
      jobTitle: employees.jobTitle,
      department: hrDepartments.name,
      hireDate: employees.hireDate,
      endDate: employees.endDate,
      confirmedOn: employees.confirmedOn,
      homeLocationId: employees.homeLocationId,
    })
    .from(employees)
    .leftJoin(hrDepartments, eq(hrDepartments._id, employees.departmentId))
    .where(eq(employees._id, employeeId))
    .limit(1);
  if (!person) throw new NotFoundError("Employee");
  const today = businessDay(options.now ?? new Date(), await branchTimeZone(person.homeLocationId, context.settings));
  const day = (value: string | null) => (value ? formatDay(value, context.locale) : null);
  const values: LetterValues = {
    "business.name": context.business,
    "business.address": context.address,
    today: day(today),
    "employee.name": person.name,
    "employee.code": person.code,
    "employee.jobTitle": person.jobTitle,
    "employee.department": person.department,
    "employee.hireDate": day(person.hireDate),
    "employee.endDate": day(person.endDate),
    "employee.confirmedOn": day(person.confirmedOn),
  };
  if (!options.withPay) return values;

  const { currency } = await accountingContext();
  const money = (amount: number) => formatCurrency(quantizeToCurrency(amount, currency), currency);
  const rates = await getDb()
    .select({ effectiveFrom: employeePayRates.effectiveFrom, payType: employeePayRates.payType, amount: employeePayRates.amount })
    .from(employeePayRates)
    .where(and(eq(employeePayRates.employeeId, employeeId), lte(employeePayRates.effectiveFrom, today)))
    .orderBy(asc(employeePayRates.effectiveFrom));
  const rate = rateOn(rates, today);
  if (rate) {
    const basic = Number(rate.amount);
    const items = await getDb()
      .select({ section: employeePayItems.section, calc: employeePayItems.calc, value: employeePayItems.value, effectiveFrom: employeePayItems.effectiveFrom, effectiveTo: employeePayItems.effectiveTo })
      .from(employeePayItems)
      .where(and(eq(employeePayItems.employeeId, employeeId), eq(employeePayItems.section, "earning")));
    const active = items.filter((item) => itemActiveOn(item, today));
    // Fixed lines and percents of basic first; a percent of gross is of that.
    const before = active.reduce((sum, item) => {
      if (item.calc === "fixed") return sum + quantizeToCurrency(Number(item.value), currency);
      if (item.calc === "percent_of_basic") return sum + quantizeToCurrency((basic * Number(item.value)) / 100, currency);
      return sum;
    }, basic);
    const gross = active
      .filter((item) => item.calc === "percent_of_gross")
      .reduce((sum, item) => sum + quantizeToCurrency((before * Number(item.value)) / 100, currency), before);
    values["pay.basic"] = money(basic);
    values["pay.gross"] = money(gross);
  }
  // W2-A writes pay changes; the latest one approved or applied names the increment.
  const [change] = await getDb()
    .select({ fromAmount: hrPayChanges.fromAmount, toAmount: hrPayChanges.toAmount, effectiveFrom: hrPayChanges.effectiveFrom })
    .from(hrPayChanges)
    .where(and(eq(hrPayChanges.employeeId, employeeId), inArray(hrPayChanges.status, ["approved", "applied"])))
    .orderBy(desc(hrPayChanges.effectiveFrom), desc(hrPayChanges.createdAt))
    .limit(1);
  if (change) {
    values["payChange.from"] = money(Number(change.fromAmount));
    values["payChange.to"] = money(Number(change.toAmount));
    values["payChange.effectiveFrom"] = day(change.effectiveFrom);
  }
  return values;
}

/** A template filled in for one person, before it is issued: what the preview shows and lets them change. */
export async function previewLetter(actor: HrActor, employeeId: string, templateId: string): Promise<{ templateId: string; title: string; body: string; needsPay: boolean }> {
  assertManage(actor);
  const employee = await loadVisibleEmployee(actor, employeeId);
  const template = await loadTemplate(templateId);
  if (template.needsPay) assertPay(actor);
  const context = await letterContext();
  const values = await letterValues(employee.id, context, { withPay: template.needsPay });
  return { templateId: template._id, title: template.name, body: fillLetter(template.body, values), needsPay: template.needsPay };
}

// ---------------------------------------------------------------------------
// Letters

type LetterRow = {
  _id: string;
  number: string;
  title: string;
  templateId: string | null;
  documentId: string | null;
  issuedByName: string | null;
  createdAt: Date;
  needsPay: boolean | null;
};

const LETTER_COLUMNS = {
  _id: employeeLetters._id,
  number: employeeLetters.number,
  title: employeeLetters.title,
  templateId: employeeLetters.templateId,
  documentId: employeeLetters.documentId,
  issuedByName: employeeLetters.issuedByName,
  createdAt: employeeLetters.createdAt,
  needsPay: hrLetterTemplates.needsPay,
};

function letterView(row: LetterRow): LetterView {
  return {
    id: row._id,
    number: row.number,
    title: row.title,
    templateId: row.templateId,
    needsPay: row.needsPay === true,
    hasPdf: row.documentId !== null,
    issuedBy: row.issuedByName,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

async function lettersWhere(where: SQL, limit = LIST_LIMIT): Promise<LetterRow[]> {
  return getDb()
    .select(LETTER_COLUMNS)
    .from(employeeLetters)
    .leftJoin(hrLetterTemplates, eq(hrLetterTemplates._id, employeeLetters.templateId))
    .where(where)
    .orderBy(desc(employeeLetters.createdAt), desc(employeeLetters._id))
    .limit(limit);
}

export async function listEmployeeLetters(actor: HrActor, employeeId: string): Promise<LetterView[]> {
  assertManage(actor);
  const employee = await loadVisibleEmployee(actor, employeeId);
  return (await lettersWhere(eq(employeeLetters.employeeId, employee.id))).map(letterView);
}

/** The letter's page from its stored wording (the business's name and address as they are now). */
async function printPage(row: { number: string; title: string; rendered: string }): Promise<string> {
  const context = await letterContext();
  return letterHtml({ business: context.business, address: context.address, number: row.number, title: row.title, body: row.rendered, locale: context.locale, direction: context.direction });
}

/** The PDF, or null when this server has no Chromium (the letter then prints from the browser). */
async function letterPdf(html: string, footer: string, direction: "ltr" | "rtl"): Promise<Buffer | null> {
  try {
    return await printHtmlToPdf(html, { direction, footerText: footer });
  } catch (error) {
    if (error instanceof PdfUnavailableError) return null;
    throw error;
  }
}

/** The person hears in the bell (`hr_letter_issued`), when they have a login. */
async function notifyLetterIssued(letter: { _id: string; number: string; title: string }, employeeId: string, settings: ISettingsData): Promise<void> {
  try {
    const [login] = await getDb()
      .select({ userId: users.id, name: users.name, email: users.email, status: users.status, preferences: users.preferences })
      .from(employees)
      .innerJoin(users, eq(users.id, employees.userId))
      .where(eq(employees._id, employeeId))
      .limit(1);
    if (!login || login.status !== USER_ACCOUNT_STATUS.ACTIVE) return;
    await dispatchNotification({
      type: "hr_letter_issued",
      channels: IN_APP_ONLY,
      recipients: [{ userId: login.userId, name: login.name, email: login.email ?? undefined, locale: login.preferences?.language || undefined }],
      settings,
      link: "/my-work?tab=letters",
      data: { letterId: letter._id },
      dedupeKey: `hr_letter_issued:${letter._id}`,
      render: (t) => {
        const values = { title: letter.title, number: letter.number };
        return {
          title: t("hr.letters.notice.title", "You have a new letter", values),
          message: t("hr.letters.notice.message", "{title} ({number}) is on My work.", values),
          actionLabel: t("hr.letters.notice.action", "See my letters"),
        };
      },
    });
  } catch (error) {
    // A notice never undoes the letter (lib/hr/hr-notices.ts).
    console.error("hr notice letter issued failed:", error);
  }
}

/**
 * Issues a letter: filled in (or as changed for this one), numbered, its PDF
 * filed on the HR file, the person told. The same request key issues it once.
 */
export async function issueLetter(actor: HrActor, employeeId: string, input: IssueLetterInput, now = new Date()): Promise<IssuedLetter> {
  assertManage(actor);
  const employee = await loadVisibleEmployee(actor, employeeId);
  if (input.requestKey) {
    const [existing] = await lettersWhere(eq(employeeLetters.requestKey, input.requestKey), 1);
    if (existing) return { letter: letterView(existing), pdf: existing.documentId !== null };
  }
  if (employee.erasedAt) throw new ValidationError("This file's personal details were erased");
  const template = await loadTemplate(input.templateId);
  if (!template.isActive) throw new ApiError("This template is switched off", 409, "LETTER_TEMPLATE_OFF");
  const wording = input.body ?? template.body;
  bodyProblems(wording);
  const needsPay = template.needsPay || templateNeedsPay(wording);
  if (needsPay) assertPay(actor);

  const context = await letterContext();
  const rendered = fillLetter(wording, await letterValues(employee.id, context, { withPay: needsPay, now }));
  const title = (input.title ?? template.name).slice(0, LETTER_TITLE_MAX);
  const number = await nextDocumentNumberFor("letter", { seedFrom: { column: employeeLetters.number }, settings: context.settings });
  const html = letterHtml({ business: context.business, address: context.address, number, title, body: rendered, locale: context.locale, direction: context.direction });
  const pdf = await letterPdf(html, [context.business, number].filter(Boolean).join(" · "), context.direction);
  const fileName = `${number}.pdf`;
  const key = pdf ? await storeDocumentFile({ bytes: pdf, name: fileName, contentType: "application/pdf" }, "application/pdf") : null;

  let saved: { _id: string };
  try {
    saved = await withTransaction("hr.letter.issue", async (tx) => {
      let documentId: string | null = null;
      if (key && pdf) {
        const [document] = await tx
          .insert(employeeDocuments)
          .values({
            employeeId: employee.id,
            kind: "letter",
            title: `${title} (${number})`.slice(0, 120),
            fileKey: key,
            fileName,
            contentType: "application/pdf",
            size: pdf.length,
            uploadedByUserId: actor.id,
            uploadedByName: actor.name,
          })
          .returning({ _id: employeeDocuments._id });
        documentId = document!._id;
      }
      const [letter] = await tx
        .insert(employeeLetters)
        .values({
          number,
          employeeId: employee.id,
          templateId: template._id,
          title,
          rendered,
          documentId,
          issuedByUserId: actor.id,
          issuedByName: actor.name,
          requestKey: input.requestKey ?? null,
          createdAt: now,
        })
        .returning({ _id: employeeLetters._id });
      return letter!;
    });
  } catch (error) {
    // No row, no way to open the file: do not leave it behind.
    if (key) await deleteDocumentFile(key);
    if (input.requestKey && isDuplicateKey(error)) {
      const [winner] = await lettersWhere(eq(employeeLetters.requestKey, input.requestKey), 1);
      if (winner) return { letter: letterView(winner), pdf: winner.documentId !== null };
    }
    throw error;
  }

  await audit(actor.audit, {
    action: "CREATE",
    resource: "employeeLetter",
    resourceId: saved._id,
    resourceName: `${number} ${employee.code} ${employee.name}`.slice(0, 200),
    // The number, the title and the template; never the wording (it may hold pay).
    changes: {
      after: { number, title, template: template.name, kind: template.kind, pdf: Boolean(pdf) },
      summary: `Issued the letter ${number} "${title}" to ${employee.code} ${employee.name}`,
    },
    metadata: { employeeId: employee.id, templateId: template._id },
  });
  await notifyLetterIssued({ _id: saved._id, number, title }, employee.id, context.settings);
  const [row] = await lettersWhere(eq(employeeLetters._id, saved._id), 1);
  return { letter: letterView(row!), pdf: Boolean(pdf) };
}

async function loadLetter(employeeId: string, letterId: string) {
  if (!isValidId(letterId)) throw new NotFoundError("Letter");
  const [row] = await getDb()
    .select({ ...LETTER_COLUMNS, rendered: employeeLetters.rendered, fileKey: employeeDocuments.fileKey, deletedAt: employeeDocuments.deletedAt })
    .from(employeeLetters)
    .leftJoin(hrLetterTemplates, eq(hrLetterTemplates._id, employeeLetters.templateId))
    .leftJoin(employeeDocuments, eq(employeeDocuments._id, employeeLetters.documentId))
    .where(and(eq(employeeLetters._id, letterId), eq(employeeLetters.employeeId, employeeId)))
    .limit(1);
  if (!row) throw new NotFoundError("Letter");
  return row;
}

type LoadedLetter = Awaited<ReturnType<typeof loadLetter>>;

async function download(row: LoadedLetter): Promise<PrivateDownload & { fileName: string }> {
  if (!row.fileKey || row.deletedAt) throw new ApiError("This letter has no PDF: print it instead", 404, "LETTER_NO_PDF");
  const fileName = `${row.number}.pdf`;
  return { ...(await documentDownload(row.fileKey, fileName)), fileName };
}

async function auditOpened(actor: HrActor, employee: { id: string; code: string; name: string }, row: LoadedLetter, how: "pdf" | "print"): Promise<void> {
  await audit(actor.audit, {
    action: "EXPORT",
    resource: "employeeLetter",
    resourceId: row._id,
    resourceName: `${row.number} ${employee.code} ${employee.name}`.slice(0, 200),
    changes: { summary: `${how === "pdf" ? "Opened" : "Printed"} the letter ${row.number} of ${employee.code} ${employee.name}` },
    metadata: { employeeId: employee.id },
  });
}

/** Opens a letter's PDF on an HR file: a five-minute link, found by the file it is on. */
export async function openEmployeeLetter(actor: HrActor, employeeId: string, letterId: string): Promise<PrivateDownload & { fileName: string }> {
  assertManage(actor);
  const employee = await loadVisibleEmployee(actor, employeeId);
  const row = await loadLetter(employee.id, letterId);
  if (row.needsPay) assertPay(actor);
  const result = await download(row);
  await auditOpened(actor, employee, row, "pdf");
  return result;
}

/** A letter's printable page, for the browser's print frame. */
export async function employeeLetterPage(actor: HrActor, employeeId: string, letterId: string): Promise<string> {
  assertManage(actor);
  const employee = await loadVisibleEmployee(actor, employeeId);
  const row = await loadLetter(employee.id, letterId);
  if (row.needsPay) assertPay(actor);
  const html = await printPage(row);
  await auditOpened(actor, employee, row, "print");
  return html;
}

// ---------------------------------------------------------------------------
// My work (Q30): the signed-in person's own letters, found by their session

async function myEmployeeId(userId: string): Promise<string | null> {
  return (await employeeOfUser(userId))?._id ?? null;
}

export async function myLetters(userId: string): Promise<LetterView[]> {
  const employeeId = await myEmployeeId(userId);
  if (!employeeId) return [];
  return (await lettersWhere(eq(employeeLetters.employeeId, employeeId))).map(letterView);
}

export async function openMyLetter(userId: string, letterId: string): Promise<PrivateDownload & { fileName: string }> {
  const employeeId = await myEmployeeId(userId);
  if (!employeeId) throw new NotFoundError("Letter");
  return download(await loadLetter(employeeId, letterId));
}

export async function myLetterPage(userId: string, letterId: string): Promise<string> {
  const employeeId = await myEmployeeId(userId);
  if (!employeeId) throw new NotFoundError("Letter");
  return printPage(await loadLetter(employeeId, letterId));
}

// ---------------------------------------------------------------------------
// A candidate's letter (§4.15): an offer, before there is an HR file

/**
 * What a candidate's letter is filled with (W2-E, §4.15): their name, the
 * opening's title and department as the job, and the day they would start.
 * There is no HR file and no pay yet, so the other employee blanks and the
 * pay blanks print blank: the person issuing types the offered pay into the
 * letter's words in the preview.
 */
export interface CandidateLetterFacts {
  name: string;
  jobTitle: string | null;
  department: string | null;
  /** The branch whose clock "today" is read on; the business's when none. */
  locationId: string | null;
  /** The day they would start, if known. */
  startsOn?: string | null;
}

export const CandidateLetterSchema = z.object({
  templateId: z.string().min(1),
  title: z.string().trim().min(1).max(LETTER_TITLE_MAX).optional(),
  body: z.string().trim().min(1).max(LETTER_BODY_MAX).optional(),
  startsOn: z.iso.date().nullish(),
});
export type CandidateLetterInput = z.infer<typeof CandidateLetterSchema>;

export interface CandidateLetter {
  templateId: string;
  templateName: string;
  kind: LetterKind;
  title: string;
  /** The words as filled in (and changed for this one). */
  body: string;
  /** The printable page: the PDF's source, and the browser's print where there is no Chromium. */
  html: string;
  /** The PDF, or null when this server has no Chromium. */
  pdf: Buffer | null;
}

async function candidateLetterValues(facts: CandidateLetterFacts, context: LetterContext, now: Date): Promise<LetterValues> {
  // No branch: an empty id falls back to the business's clock.
  const zone = await branchTimeZone(facts.locationId ?? "", context.settings);
  const day = (value: string | null | undefined) => (value ? formatDay(value, context.locale) : null);
  return {
    "business.name": context.business,
    "business.address": context.address,
    today: day(businessDay(now, zone)),
    "employee.name": facts.name,
    "employee.jobTitle": facts.jobTitle,
    "employee.department": facts.department,
    "employee.hireDate": day(facts.startsOn),
  };
}

/** A template filled in for a candidate: what the offer dialog shows and lets them change. */
export async function previewCandidateLetter(
  actor: HrActor,
  facts: CandidateLetterFacts,
  templateId: string,
  now = new Date(),
): Promise<{ templateId: string; title: string; body: string; kind: LetterKind }> {
  assertManage(actor);
  const template = await loadTemplate(templateId);
  if (!template.isActive) throw new ApiError("This template is switched off", 409, "LETTER_TEMPLATE_OFF");
  const context = await letterContext();
  return { templateId: template._id, title: template.name, kind: template.kind, body: fillLetter(template.body, await candidateLetterValues(facts, context, now)) };
}

/**
 * Makes a candidate's letter: filled in (or as changed for this one), its
 * page and its PDF, handed back to be opened or printed. It is not filed and
 * takes no LTR- number: a letter is filed on an HR file
 * (`employee_letters.employee_id`), which a candidate does not have yet. The
 * recruitment service notes on the candidate that it was made.
 */
export async function makeCandidateLetter(actor: HrActor, facts: CandidateLetterFacts, input: CandidateLetterInput, now = new Date()): Promise<CandidateLetter> {
  assertManage(actor);
  const template = await loadTemplate(input.templateId);
  if (!template.isActive) throw new ApiError("This template is switched off", 409, "LETTER_TEMPLATE_OFF");
  const wording = input.body ?? template.body;
  bodyProblems(wording);
  const context = await letterContext();
  const body = fillLetter(wording, await candidateLetterValues({ ...facts, startsOn: input.startsOn ?? facts.startsOn }, context, now));
  const title = (input.title ?? template.name).slice(0, LETTER_TITLE_MAX);
  const html = letterHtml({ business: context.business, address: context.address, number: "", title, body, locale: context.locale, direction: context.direction });
  const pdf = await letterPdf(html, context.business, context.direction);
  return { templateId: template._id, templateName: template.name, kind: template.kind, title, body, html, pdf };
}

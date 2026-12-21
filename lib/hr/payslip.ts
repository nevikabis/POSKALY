import "server-only";

import { after } from "next/server";
import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { defaultLocale, isValidLocale, type Locale } from "@/config/i18n.config";
import { ConflictError, NotFoundError, ServiceUnavailableError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { accountingContext } from "@/lib/accounting/accounting-context";
import type { AccountingViewer } from "@/lib/accounting/accounting-actor";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { brandedEmailHtml } from "@/lib/email/email-layout";
import { isEmailDeliveryConfigured, sendEmailWithOutcome } from "@/lib/email/email";
import { printHtmlToPdf, PdfUnavailableError } from "@/lib/exports/chrome-pdf";
import { formatDay, reportHtml } from "@/lib/exports/report-html";
import { safeFilename, type ExportRow, type ReportDocument } from "@/lib/exports/report-document";
import { maskNumber } from "@/lib/hr/pay-access";
import { isPercentLine, PAY_ITEM_NAMES } from "@/lib/hr/pay-calc";
import { LATE_ITEM_NAMES } from "@/lib/hr/pay-steps/late";
import { payRunRecordById, type PayRunLineRecord, type PayRunRecord } from "@/lib/hr/pay-run-records";
import { TAX_LINE_NAME } from "@/lib/hr/pay-steps/tax";
import { taxKeptThisYear } from "@/lib/hr/tax";
import { quantizeToCurrency } from "@/lib/intl/money";
import { notificationTranslator, type NotificationTranslator } from "@/lib/notifications/notification-text";
import { getDb } from "@/lib/pg/client";
import { emailDeliveries, employees, locations, payRunLines, payRuns, users } from "@/lib/pg/schema";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * Payslips (docs/HRM_PLAN.md P29, §4.10): one person's pay for one run as a
 * document (`ReportDocument`, A4, right-to-left languages too), printed to a
 * PDF (`printHtmlToPdf`; without Chrome, 503 `PDF_UNAVAILABLE`), one person's
 * or everyone's in one file, a page each.
 *
 * What it shows: the business, the person and the period; earnings, then
 * deductions; net pay and where it goes (the bank's last four digits); the
 * year's gross and net so far. The business's own contributions only when
 * Settings → HR says so.
 *
 * Email (off until Settings → HR switches it on, or sent by a press): the PDF
 * as an attachment, once per payslip (`payslip:<line id>`); once the mail
 * server took it, the copy in the outbox is emptied (pay is private). A demo
 * sends nothing.
 *
 * Only approved runs have payslips (paid or not); a draft is not one yet.
 */

const POSTED = ["approved", "part_paid", "paid"] as const;

/**
 * The year's figures so far for each person of a run: their approved lines of the same calendar year, up to this
 * run's period. A bonus run (HRM2 E2) is one of them, dated its pay day.
 */
export async function yearToDate(run: Pick<PayRunRecord, "periodEnd">, employeeIds: readonly string[]): Promise<Map<string, { gross: number; net: number }>> {
  const totals = new Map<string, { gross: number; net: number }>();
  if (employeeIds.length === 0) return totals;
  const rows = await getDb()
    .select({ employeeId: payRunLines.employeeId, gross: payRunLines.gross, net: payRunLines.net })
    .from(payRunLines)
    .innerJoin(payRuns, eq(payRuns._id, payRunLines.payRunId))
    .where(
      and(
        inArray(payRunLines.employeeId, [...employeeIds]),
        eq(payRunLines.active, true),
        inArray(payRuns.status, [...POSTED]),
        gte(payRuns.periodEnd, `${run.periodEnd.slice(0, 4)}-01-01`),
        lte(payRuns.periodEnd, run.periodEnd),
      ),
    );
  for (const row of rows) {
    const total = totals.get(row.employeeId) ?? { gross: 0, net: 0 };
    total.gross += row.gross;
    total.net += row.net;
    totals.set(row.employeeId, total);
  }
  return totals;
}

/** The words of an auto line by what it is; a line someone named keeps its name. */
const ITEM_KEYS = new Map<string, string>(Object.entries(PAY_ITEM_NAMES).map(([key, name]) => [name, key]));
/** HRM2 (W1-B): the late rule's lines, worded under its own keys. */
const LATE_ITEM_KEYS = new Map<string, string>(Object.entries(LATE_ITEM_NAMES).map(([key, name]) => [name, key]));

export function payslipItemLabel(item: { name: string; source: string }, t: NotificationTranslator): string {
  if (item.source !== "auto") return item.name;
  const advance = /^Advance (\S+)$/.exec(item.name);
  if (advance) return t("hr.payslip.items.advance", "Advance {number}", { number: advance[1]! });
  if (item.name === TAX_LINE_NAME) return t("hr.tax.payslipLine", "Income tax");
  const key = ITEM_KEYS.get(item.name);
  if (key) return t(`hr.payslip.items.${key}`, item.name);
  const late = LATE_ITEM_KEYS.get(item.name);
  return late ? t(`hr.lateRule.items.${late}`, item.name) : item.name;
}

export interface PayslipFacts {
  business: string;
  currency: string;
  /** HRM2: a bonus run's payslip is titled so, and names the bonus in place of a period (`kind` regular when not said). */
  run: Pick<PayRunRecord, "number" | "periodStart" | "periodEnd" | "payDay"> & Partial<Pick<PayRunRecord, "kind" | "title">>;
  line: Pick<
    PayRunLineRecord,
    "employeeName" | "employeeCode" | "jobTitle" | "departmentName" | "items" | "gross" | "deductions" | "net" | "employerCost" | "paid" | "bank"
  >;
  branchName: string | null;
  yearToDate: { gross: number; net: number };
  /** HRM2 §4.7: the income tax kept back in the tax year so far, this run's included (Settings → HR → Income tax "show on the payslip"). */
  taxYearToDate?: { yearName: string; withheld: number } | null;
  showEmployer: boolean;
  /** "Generated 12 Oct 2026 14:05", already worded. */
  generatedAt?: string | null;
}

/** One payslip as a document, in the given words. Pure: the snapshot test reads it. */
export function payslipDocument(facts: PayslipFacts, t: NotificationTranslator): ReportDocument {
  const { run, line } = facts;
  const locale = t.locale;
  const q = (value: number) => quantizeToCurrency(value, facts.currency);
  const amountColumns = [
    { key: "item", label: t("hr.payslip.item", "Item") },
    { key: "quantity", label: t("hr.payslip.quantity", "Hours or days"), kind: "number" as const },
    { key: "rate", label: t("hr.payslip.rate", "Rate"), kind: "money" as const },
    { key: "amount", label: t("hr.payslip.amount", "Amount"), kind: "money" as const },
  ];
  const rowsOf = (section: "earning" | "deduction" | "employer", totalLabel: string, total: number): ExportRow[] => [
    ...line.items
      .filter((item) => item.section === section)
      .map((item) => {
        // A regular line's rate is a percent, not money: it goes with the name.
        const percent = isPercentLine(item);
        const label = payslipItemLabel(item, t);
        return { cells: { item: percent ? `${label} (${item.rate}%)` : label, quantity: item.quantity ?? null, rate: percent ? null : (item.rate ?? null), amount: item.amount } };
      }),
    { style: "total" as const, cells: { item: totalLabel, quantity: null, rate: null, amount: total } },
  ];
  const bank = line.bank?.accountNumber ? [line.bank.bankName, maskNumber(line.bank.accountNumber)].filter(Boolean).join(" ") : null;
  const sections: ReportDocument["sections"] = [
    { title: t("hr.payslip.earnings", "Earnings"), columns: amountColumns, rows: rowsOf("earning", t("hr.payslip.gross", "Gross pay"), line.gross) },
    { title: t("hr.payslip.deductions", "Deductions"), columns: amountColumns, rows: rowsOf("deduction", t("hr.payslip.totalDeductions", "Total deductions"), line.deductions) },
  ];
  if (facts.showEmployer && line.items.some((item) => item.section === "employer")) {
    sections.push({
      title: t("hr.payslip.employer", "Paid by the business"),
      columns: amountColumns,
      rows: rowsOf("employer", t("hr.payslip.totalEmployer", "Total paid by the business"), line.employerCost),
      note: t("hr.payslip.employerNote", "On top of your pay, not taken from it."),
    });
  }
  const summaryColumns = [
    { key: "label", label: t("hr.payslip.summary", "Summary") },
    { key: "value", label: t("hr.payslip.amount", "Amount"), kind: "money" as const },
  ];
  sections.push({
    title: t("hr.payslip.netPay", "Net pay"),
    columns: summaryColumns,
    rows: [
      { style: "total", cells: { label: t("hr.payslip.netPay", "Net pay"), value: line.net } },
      { cells: { label: t("hr.payslip.paidSoFar", "Paid so far"), value: line.paid } },
      { cells: { label: t("hr.payslip.ytdGross", "Gross pay this year"), value: q(facts.yearToDate.gross) } },
      { cells: { label: t("hr.payslip.ytdNet", "Net pay this year"), value: q(facts.yearToDate.net) } },
      ...(facts.taxYearToDate
        ? [{ cells: { label: t("hr.tax.payslipYearToDate", "Income tax kept in {year}", { year: facts.taxYearToDate.yearName }), value: q(facts.taxYearToDate.withheld) } }]
        : []),
    ],
    note: bank ? t("hr.payslip.paidTo", "Paid to {bank}", { bank }) : undefined,
  });
  const role = [line.jobTitle, line.departmentName].filter(Boolean).join(" · ");
  const bonus = run.kind === "bonus";
  return {
    title: bonus ? t("hr.bonus.payslipTitle", "Bonus payslip") : t("hr.payslip.title", "Payslip"),
    business: facts.business,
    meta: [
      { label: t("hr.payslip.employee", "Employee"), value: `${line.employeeName} · ${line.employeeCode}` },
      ...(role ? [{ label: t("hr.payslip.role", "Job"), value: role }] : []),
      ...(facts.branchName ? [{ label: t("hr.payslip.branch", "Branch"), value: facts.branchName }] : []),
      bonus
        ? { label: t("hr.bonus.payslipBonus", "Bonus"), value: run.title || t("hr.bonus.payslipTitle", "Bonus payslip") }
        : { label: t("hr.payslip.period", "Period"), value: `${formatDay(run.periodStart, locale)} – ${formatDay(run.periodEnd, locale)}` },
      { label: t("hr.payslip.payDay", "Pay day"), value: formatDay(run.payDay, locale) },
      { label: t("hr.payslip.payRun", "Pay run"), value: run.number },
    ],
    currency: facts.currency,
    locale,
    direction: t.direction,
    sections,
    footer: facts.generatedAt ?? undefined,
    filename: safeFilename(`${bonus ? "bonus-payslip" : "payslip"}-${run.number}-${line.employeeCode}`),
  };
}

/** Several documents as one file, a page each (one stylesheet, the bodies one after another). */
function joinedHtml(docs: readonly ReportDocument[]): string {
  const pages = docs.map((doc) => reportHtml(doc));
  if (pages.length === 1) return pages[0]!;
  const bodyOf = (html: string) => html.slice(html.indexOf("<body>") + "<body>".length, html.lastIndexOf("</body>"));
  const first = pages[0]!;
  const head = first.slice(0, first.indexOf("<body>") + "<body>".length);
  const body = pages.map((page, index) => `<div${index < pages.length - 1 ? ' style="break-after: page"' : ""}>${bodyOf(page)}</div>`).join("");
  return `${head}${body}</body>\n</html>`;
}

function languageOf(settings: Pick<ISettingsData, "general">, asked?: string | null): Locale {
  if (asked && isValidLocale(asked)) return asked;
  const business = String(settings.general?.defaultLanguage ?? "");
  return isValidLocale(business) ? business : defaultLocale;
}

function generatedAt(locale: Locale, timezone: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(now);
  } catch {
    return now.toISOString();
  }
}

/** The documents of a run's payslips (one person's, or everyone's), in a language. */
async function payslipDocuments(run: PayRunRecord, lineIds: readonly string[] | null, locale: Locale, settings: ISettingsData) {
  if (!(POSTED as readonly string[]).includes(run.status)) throw new ConflictError("A payslip is made once the pay run is approved");
  const lines = lineIds ? run.lines.filter((line) => lineIds.includes(line._id)) : run.lines;
  if (lines.length === 0) throw new NotFoundError("Payslip");
  const { currency, timezone } = await accountingContext();
  const [ytd, branchRows, taxYtd] = await Promise.all([
    yearToDate(run, lines.map((line) => line.employeeId)),
    getDb()
      .select({ _id: locations._id, name: locations.name })
      .from(locations)
      .where(inArray(locations._id, [...new Set(lines.map((line) => line.locationId))])),
    taxKeptThisYear(run, lines.map((line) => line.employeeId), settings),
  ]);
  const branches = new Map(branchRows.map((row) => [row._id, row.name]));
  const t = notificationTranslator(locale);
  const showEmployer = normalizeHrSettings(settings.hr).payslipShowEmployer;
  const footer = t("hr.payslip.generated", "Made {at}", { at: generatedAt(t.locale, timezone) });
  return lines.map((line) => ({
    line,
    doc: payslipDocument(
      {
        business: settings.general?.storeName?.trim() || "",
        currency,
        run,
        line,
        branchName: branches.get(line.locationId) ?? null,
        yearToDate: ytd.get(line.employeeId) ?? { gross: line.gross, net: line.net },
        taxYearToDate: taxYtd.get(line.employeeId) ?? null,
        showEmployer,
        generatedAt: footer,
      },
      t,
    ),
  }));
}

async function printed(docs: readonly ReportDocument[]): Promise<Buffer> {
  try {
    return await printHtmlToPdf(joinedHtml(docs), { direction: docs[0]!.direction, footerText: [docs[0]!.business, docs[0]!.title].filter(Boolean).join(" · ") });
  } catch (error) {
    if (error instanceof PdfUnavailableError) throw new ServiceUnavailableError(error.message, undefined, "PDF_UNAVAILABLE");
    throw error;
  }
}

/** A run's payslips as a PDF: one person's (`lineId`) or everyone's, a page each. */
export async function payslipPdf(
  run: PayRunRecord,
  options: { lineId?: string | null; locale?: string | null },
  viewer: Pick<AccountingViewer, "userId" | "name"> & { audit?: AuditContext },
): Promise<{ filename: string; pdf: Buffer }> {
  const settings = await getSettingsLean();
  const documents = await payslipDocuments(run, options.lineId ? [options.lineId] : null, languageOf(settings, options.locale), settings);
  const pdf = await printed(documents.map((entry) => entry.doc));
  const filename = documents.length === 1 ? `${documents[0]!.doc.filename}.pdf` : `${safeFilename(`payslips-${run.number}`)}.pdf`;
  if (viewer.audit) {
    await audit(viewer.audit, {
      action: "EXPORT",
      resource: "payRun",
      resourceId: run._id,
      resourceName: run.number,
      changes: { summary: documents.length === 1 ? `Printed ${documents[0]!.line.employeeName}'s payslip of ${run.number}` : `Printed the payslips of ${run.number} (${documents.length})` },
    });
  }
  return { filename, pdf };
}

export interface PayslipEmailResult {
  sent: number;
  queued: number;
  /** Nobody to send to: no email on the file or the login. */
  noEmail: number;
}

/**
 * Emails each payslip of an approved run (or the chosen ones) to its person,
 * once each: a payslip already sent is skipped by its dedupe key. The outbox's
 * copy is emptied once the mail server took it.
 */
export async function emailPayslips(runId: string, options: { lineIds?: readonly string[] | null } = {}, actor?: { audit: AuditContext } | null): Promise<PayslipEmailResult> {
  const result: PayslipEmailResult = { sent: 0, queued: 0, noEmail: 0 };
  if (isDemoModeEnabled()) return result;
  const settings = await getSettingsLean();
  const { timezone } = await accountingContext();
  const run = await payRunRecordById(runId, timezone);
  if (!run) throw new NotFoundError("Pay run");
  if (!isEmailDeliveryConfigured(settings)) throw new ConflictError("Email is not set up: Settings → Email first");
  const lines = options.lineIds ? run.lines.filter((line) => options.lineIds!.includes(line._id)) : run.lines;
  const contacts = await getDb()
    .select({ _id: employees._id, email: employees.email, loginEmail: users.email, preferences: users.preferences })
    .from(employees)
    .leftJoin(users, eq(users.id, employees.userId))
    .where(inArray(employees._id, lines.map((line) => line.employeeId)));
  const contactOf = new Map(contacts.map((row) => [row._id, row]));
  for (const line of lines) {
    const contact = contactOf.get(line.employeeId);
    const to = contact?.loginEmail?.trim() || contact?.email?.trim();
    if (!to) {
      result.noEmail += 1;
      continue;
    }
    const locale = languageOf(settings, contact?.preferences?.language ?? null);
    const [{ doc }] = await payslipDocuments(run, [line._id], locale, settings);
    const pdf = await printed([doc!]);
    const t = notificationTranslator(locale);
    const values = {
      name: line.employeeName,
      // HRM2: a bonus run is named by its title, not a period.
      period: run.kind === "bonus" && run.title ? run.title : `${formatDay(run.periodStart, locale)} – ${formatDay(run.periodEnd, locale)}`,
      business: settings.general?.storeName?.trim() || "",
    };
    const title = run.kind === "bonus" ? t("hr.bonus.emailTitle", "Your bonus payslip: {period}", values) : t("hr.payslip.emailTitle", "Your payslip for {period}", values);
    const dedupeKey = `payslip:${line._id}`;
    const outcome = await sendEmailWithOutcome({
      to,
      subject: title,
      html: brandedEmailHtml({
        settings,
        t,
        title,
        greeting: t("hr.payslip.emailGreeting", "Hello {name},", values),
        paragraphs: [t("hr.payslip.emailBody", "Your payslip from {business} for {period} is attached.", values)],
        action: null,
      }),
      attachments: [{ filename: `${doc!.filename}.pdf`, content: pdf, contentType: "application/pdf" }],
      settings,
      category: "payslip",
      dedupeKey,
    });
    if (outcome.sent) {
      result.sent += 1;
      // Pay is private: once the mail server has it, the outbox keeps no copy of the payslip.
      await getDb().update(emailDeliveries).set({ html: "", text: "", attachments: [] }).where(and(eq(emailDeliveries.dedupeKey, dedupeKey), eq(emailDeliveries.status, "sent")));
      await getDb().update(payRunLines).set({ payslipSentAt: new Date() }).where(eq(payRunLines._id, line._id));
    } else result.queued += 1;
  }
  if (actor) {
    await audit(actor.audit, {
      action: "CREATE",
      resource: "payRun",
      resourceId: run._id,
      resourceName: run.number,
      changes: { summary: `Emailed the payslips of ${run.number}: ${result.sent} sent, ${result.queued} queued, ${result.noEmail} without an email address`, after: { ...result } },
      metadata: { kind: "payslip_email" },
    });
  }
  return result;
}

/**
 * Emails a run's payslips after it was approved (Settings → HR "Email
 * payslips"), never failing the approval: in a request it runs after the
 * response, and whatever goes wrong is logged.
 */
export async function emailPayslipsSafely(runId: string): Promise<void> {
  const task = async () => {
    try {
      await emailPayslips(runId);
    } catch (error) {
      console.error("HR: could not email the payslips of", runId, error);
    }
  };
  try {
    after(task);
  } catch {
    await task();
  }
}

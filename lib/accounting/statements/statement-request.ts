import "server-only";

import { defaultLocale, getLocaleDirection, isValidLocale, type Locale } from "@/config/i18n.config";
import { LOCALE_COOKIE_NAME } from "@/lib/i18n/locale-prefix";
import type { LocationScope } from "@/lib/access/scope";
import { successResponse } from "@/lib/api/response";
import { exportReport } from "@/lib/exports/export-response";
import type { ReportDocument } from "@/lib/exports/report-document";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { resolveStatementPeriod, type StatementPeriod } from "@/lib/accounting/statements/statement-period";
import { statementContext, type StatementContext } from "@/lib/accounting/statements/statement-context";
import { fallbackTranslator, type Translate } from "@/lib/accounting/statements/statement-text";
import type { DocumentContext } from "@/lib/accounting/statements/statement-documents";
import type { StatementFormat } from "@/lib/accounting/statements/statement-schemas";

/**
 * What a statement route needs besides the figures: the period its URL
 * names (in the business's days and fiscal year), and for a file, the
 * reader's language, the branch's name and when it was made.
 */

export function periodOf(query: { period?: string; from?: string; to?: string }, ctx: StatementContext): StatementPeriod {
  return resolveStatementPeriod(query, ctx.today, ctx.fiscalYearStart);
}

/** The language a file is written in: the one the screen asked for, else the locale cookie's. */
export function fileLocale(asked: string | undefined, cookies?: { get(name: string): { value: string } | undefined }): Locale {
  if (asked && isValidLocale(asked)) return asked;
  const cookie = cookies?.get(LOCALE_COOKIE_NAME)?.value ?? "";
  return isValidLocale(cookie) ? cookie : defaultLocale;
}

export async function serverTranslate(locale: Locale): Promise<Translate> {
  try {
    const { getTranslations } = await import("next-intl/server");
    const t = await getTranslations({ locale });
    return fallbackTranslator({
      has: (key) => t.has(key as never),
      t: (key, values) => t(key as never, values as never),
    });
  } catch {
    return fallbackTranslator({ has: () => false, t: (key) => key });
  }
}

export async function documentContext(
  locale: Locale,
  scope: LocationScope,
  locationId: string | null,
  ctx: StatementContext,
  now = new Date(),
): Promise<DocumentContext> {
  const branches = locationId ? await visibleBranches(scope) : [];
  let generatedAt: string;
  try {
    generatedAt = new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { dateStyle: "medium", timeStyle: "short", timeZone: ctx.timezone }).format(now);
  } catch {
    generatedAt = now.toISOString();
  }
  return {
    t: await serverTranslate(locale),
    locale,
    direction: getLocaleDirection(locale),
    businessName: ctx.businessName,
    branchName: locationId ? (branches.find((branch) => branch._id === locationId)?.name ?? null) : null,
    generatedAt,
  };
}

/**
 * The answer of a statement route: the result as JSON, or its file. The file
 * is laid out from the very result the JSON carries.
 */
export async function statementAnswer<T extends { locationId: string | null }>(
  result: T,
  options: {
    format: StatementFormat;
    locale: string | undefined;
    cookies?: { get(name: string): { value: string } | undefined };
    scope: LocationScope;
    toDocument: (result: T, ctx: DocumentContext) => ReportDocument;
    landscape?: boolean;
  },
): Promise<Response> {
  if (options.format === "json") return successResponse(result);
  const ctx = await statementContext();
  const docCtx = await documentContext(fileLocale(options.locale, options.cookies), options.scope, result.locationId, ctx);
  return exportReport(options.toDocument(result, docCtx), options.format, { landscape: options.landscape });
}

/** A file only (no JSON twin): G2's aging and statements, laid out by `build`. */
export async function fileAnswer(options: {
  format: "csv" | "pdf";
  locale: string | undefined;
  cookies?: { get(name: string): { value: string } | undefined };
  scope: LocationScope;
  locationId: string | null;
  build: (ctx: DocumentContext) => ReportDocument;
  landscape?: boolean;
}): Promise<Response> {
  const ctx = await statementContext();
  const docCtx = await documentContext(fileLocale(options.locale, options.cookies), options.scope, options.locationId, ctx);
  return exportReport(options.build(docCtx), options.format, { landscape: options.landscape });
}

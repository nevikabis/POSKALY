import "server-only";

import type { LocationScope } from "@/lib/access/scope";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { businessDaysOf } from "@/lib/accounting/journal-read";
import { fileAnswer } from "@/lib/accounting/statements/statement-request";
import type { DocumentContext } from "@/lib/accounting/statements/statement-documents";
import { businessDay } from "@/lib/dates/business-time";
import type { ListFile } from "@/lib/exports/list-document";
import { EXPORT_MAX_ROWS, type ReportDocument } from "@/lib/exports/report-document";
import { formatDay } from "@/lib/exports/report-html";

/**
 * A list screen's CSV or PDF (2026-10-27): its rows read again without the
 * page, up to the export limit, each instant as the business's day, the
 * Date filter's period in the reader's words, and the file answered as the
 * journals' and statements' are (statement-request.ts). The list's own read
 * picks the rows, so the file holds what the filters show.
 */
export async function listFileAnswer<Row>(options: {
  format: "csv" | "pdf";
  locale: string | undefined;
  cookies?: { get(name: string): { value: string } | undefined };
  scope: LocationScope;
  locationId?: string | null;
  /** The Date filter's value, when the list has one. */
  date?: string;
  rows: (limit: number) => Promise<readonly Row[]>;
  build: (file: ListFile<Row>, ctx: DocumentContext) => ReportDocument;
}): Promise<Response> {
  const now = new Date();
  const [rows, { currency, timezone }] = await Promise.all([options.rows(EXPORT_MAX_ROWS), accountingContext()]);
  const days = businessDaysOf(options.date, now, timezone);
  return fileAnswer({
    format: options.format,
    locale: options.locale,
    cookies: options.cookies,
    scope: options.scope,
    locationId: options.locationId ?? null,
    build: (ctx) =>
      options.build(
        {
          rows,
          currency,
          dayOf: (iso) => businessDay(new Date(iso), timezone),
          period: days ? `${formatDay(days.from, ctx.locale)} – ${formatDay(days.to, ctx.locale)}` : null,
        },
        ctx,
      ),
    landscape: true,
  });
}

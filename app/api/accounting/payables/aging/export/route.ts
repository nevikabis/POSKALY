import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { formatDay } from "@/lib/exports/report-html";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { payablesAging, payablesAsOfDay } from "@/lib/payables/statements";
import { payablesAgingDocument } from "@/lib/accounting/statements/party-documents";
import { fileAnswer } from "@/lib/accounting/statements/statement-request";
import { AgingExportQuerySchema } from "@/lib/accounting/statements/statement-schemas";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";
import { AgingQuerySchema } from "@/lib/accounting/money-schemas";

/** The statements' aging file query, with the Payables screen's as-of day. */
const PayablesAgingExportQuerySchema = AgingExportQuerySchema.extend({ asOf: AgingQuerySchema.shape.asOf });

/**
 * GET /api/accounting/payables/aging/export?location=&party=&asOf=&format=csv|pdf&locale=
 * — Money review gap 4: Accounting → Payables as a file, as of the day the
 * screen shows (none: today), that day in the file's title. The layout is the
 * statements' (party-documents.ts `payablesAgingDocument`).
 */
export const GET = withApi(
  { auth: "user", permission: STATEMENT_PERMISSIONS.payablesAging, rateLimit: { action: "accounting:statements", preset: "moderate" } },
  async ({ request, session }) => {
    const query = validateQuery(request, PayablesAgingExportQuerySchema);
    const viewer = accountingViewerOf(session.user);
    const asOfDay = await payablesAsOfDay(query.asOf);
    const aging = await payablesAging(viewer, { locationId: query.location ?? null, supplierId: query.party ?? null, asOfDay });
    return fileAnswer({
      format: query.format,
      locale: query.locale,
      cookies: request.cookies,
      scope: viewer.scope,
      locationId: query.location ?? null,
      build: (ctx) => {
        const document = payablesAgingDocument(aging, ctx);
        return { ...document, title: `${document.title} · ${formatDay(aging.asOfDay, ctx.locale)}` };
      },
      landscape: true,
    });
  },
);

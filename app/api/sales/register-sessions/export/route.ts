import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { csvFileResponse, datedCsvFilename } from "@/lib/catalog/csv";
import { listFileAnswer } from "@/lib/exports/list-file";
import { drawerReaderOf, listRegisterSessions, registerSessionTotals } from "@/lib/pos/register-session";
import { registerSessionViews } from "@/lib/pos/register-session-dto";
import { buildRegisterSessionExport } from "@/lib/pos/register-session-export";
import { saleViewerOf } from "@/lib/sales/sale-access";
import { everyPage, registerSessionListDocument, saleFileQuery } from "@/lib/sales/sale-list-documents";
import { filterValue, sessionFilterQuery, SessionsFilterSchema } from "@/lib/sales/sale-screens";

/**
 * GET /api/sales/register-sessions/export — the register sessions file for the
 * list's filters, the drawers the viewer may read (`sales.view`): the detailed
 * CSV, or (`format=pdf`, `locale`) the list as the screen shows it, open
 * drawers with live totals unless counted blind, like every list's PDF. It
 * reads the list's own query string, so the file holds the rows the screen
 * showed. Audited: the row is the only trace a copy was taken.
 */
export const GET = withApi(
  { auth: "user", permission: "sales.view", rateLimit: { action: "sales:register-sessions:export", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, SessionsFilterSchema.extend(saleFileQuery));
    const viewer = saleViewerOf(session.user);
    const reader = await drawerReaderOf(viewer);
    const filter = await sessionFilterQuery(query);
    const metadata = {
      search: query.search,
      status: query.status,
      location: query.location,
      register: query.register,
      date: query.date,
      openedBy: query.openedBy,
      closedBy: query.closedBy,
      result: query.result,
    };
    if (query.format === "pdf") {
      await audit(createAuditContext(request, session), {
        action: "EXPORT",
        resource: "registerSession",
        changes: { summary: "Exported the register sessions list as a PDF" },
        metadata: { ...metadata, format: "pdf" },
      });
      return listFileAnswer({
        format: "pdf",
        locale: query.locale,
        cookies: request.cookies,
        scope: viewer.scope,
        locationId: filterValue(query.location) ?? null,
        date: query.date,
        rows: (limit) =>
          everyPage(limit, async (page) => {
            const list = await listRegisterSessions({ ...filter, page, limit: 100 }, reader);
            const totals = new Map(
              await Promise.all(
                list.sessions.filter((row) => reader.seesExpected && row.status === "open").map(async (row) => [String(row._id), await registerSessionTotals(row)] as const),
              ),
            );
            return { rows: await registerSessionViews(list.sessions, totals), total: list.total };
          }),
        build: registerSessionListDocument,
      });
    }
    const { lines, count, truncated } = await buildRegisterSessionExport(filter, reader);
    await audit(createAuditContext(request, session), {
      action: "EXPORT",
      resource: "registerSession",
      changes: { summary: `Exported ${count} register sessions${truncated ? " (the first 100,000)" : ""}` },
      metadata,
    });
    return csvFileResponse(datedCsvFilename("register-sessions"), lines);
  },
);

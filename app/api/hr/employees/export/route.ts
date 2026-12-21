import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { audit } from "@/lib/audit";
import { csvFileResponse } from "@/lib/catalog/csv";
import { buildEmployeeExport } from "@/lib/hr/employee-export";
import { EmployeeListQuerySchema } from "@/lib/hr/employee-schemas";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";

/**
 * GET /api/hr/employees/export — the list as CSV (P39): the same filters as
 * the page, every page, in the import's columns, by the reader's tiers.
 * Recorded in the Activity Log once the file is built.
 */
export const GET = withApi(
  { auth: "user", permission: "hr.view", rateLimit: { action: "hr:employees:export", preset: "lenient" } },
  async ({ request, session }) => {
    await assertHrOn();
    const { page: _page, limit: _limit, ...filters } = validateQuery(request, EmployeeListQuerySchema);
    const actor = hrActorOf(request, session);
    const file = await buildEmployeeExport(actor, filters);
    await audit(actor.audit, {
      action: "EXPORT",
      resource: "employee",
      changes: { summary: `Exported ${file.rowCount} ${file.rowCount === 1 ? "employee" : "employees"} as CSV` },
      metadata: { rowCount: file.rowCount, filters },
    });
    return csvFileResponse(file.filename, file.lines);
  },
);

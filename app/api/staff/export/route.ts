import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { auditStaffExported } from "@/lib/access/audit-staff";
import { buildStaffExport } from "@/lib/access/staff-export";
import { staffActorOf } from "@/lib/access/staff-rules";
import { StaffListQuerySchema } from "@/lib/access/staff-schemas";

/**
 * GET /api/staff/export — the staff list as CSV: the same search, status,
 * role and branch the page shows, every page of it. Recorded in the
 * Activity Log once the file is built.
 */
export const GET = withApi(
  // Roles review 19: whoever sees the list may download it.
  { auth: "user", permission: "staff.view", rateLimit: { action: "staff:export", preset: "lenient" } },
  async ({ request, session }) => {
    const { search, status, roleId, locationId } = validateQuery(request, StaffListQuerySchema);
    const file = await buildStaffExport(staffActorOf(session.user), { search, status, roleId, locationId });
    await auditStaffExported(createAuditContext(request, session), {
      rowCount: file.rowCount,
      filters: { search, status, roleId, locationId },
    });
    return new Response(file.body, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${file.filename}"`,
        "Cache-Control": "no-store",
      },
    });
  },
);

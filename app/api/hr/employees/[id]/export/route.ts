import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/handler";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { employeeDataExport } from "@/lib/hr/privacy";

type Params = { id: string };

/**
 * GET /api/hr/employees/:id/export — everything HR holds on one person, as a
 * JSON file (P34, a person's right of access): the owner's only. Logged as
 * an export, never cached.
 */
export const GET = withApi<Params>(
  { auth: "user", permission: "hr.view_private", rateLimit: { action: "hr:employees:data-export", preset: "moderate" } },
  async ({ request, session, params }) => {
    await assertHrOn();
    const data = await employeeDataExport(hrActorOf(request, session), params.id);
    const filename = `${data.employee.code.replace(/[^A-Za-z0-9_-]/g, "") || "employee"}-data.json`;
    return new NextResponse(JSON.stringify(data, null, 2), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  },
);

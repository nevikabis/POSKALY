import { withApi } from "@/lib/api/handler";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { exportTaxYear } from "@/lib/hr/tax";

/** GET /api/hr/tax-years/{id}/export — a tax year as a JSON file: its slabs and rules, nobody's data (E1). */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:tax-years:export", preset: "moderate" } },
  async ({ params, session }) => {
    await assertHrOn();
    await assertHrFeature("tax");
    const { filename, file } = await exportTaxYear(params.id, accountingViewerOf(session.user));
    return new Response(`${JSON.stringify(file, null, 2)}\n`, {
      headers: { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" },
    });
  },
);

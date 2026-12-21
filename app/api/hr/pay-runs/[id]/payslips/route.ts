import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { PayslipQuerySchema } from "@/lib/hr/pay-run-schemas";
import { loadPayRun } from "@/lib/hr/pay-runs";
import { payslipPdf } from "@/lib/hr/payslip";

/** GET /api/hr/pay-runs/{id}/payslips — the payslips as a PDF: one person's (`lineId`) or everyone's, a page each (503 without Chrome). */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:pay-runs:payslips", preset: "moderate" } },
  async ({ request, params, session }) => {
    await assertHrOn();
    const query = validateQuery(request, PayslipQuerySchema);
    const actor = accountingActorOf(request, session);
    const run = await loadPayRun(params.id, actor, (await accountingContext()).timezone);
    const { filename, pdf } = await payslipPdf(run, query, actor);
    return new Response(new Uint8Array(pdf), {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" },
    });
  },
);

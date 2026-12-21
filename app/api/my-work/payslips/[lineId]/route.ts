import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { MyPayslipQuerySchema, myPayslipPdf } from "@/lib/hr/my-payslips";

/**
 * GET /api/my-work/payslips/:lineId — one of their own payslips as a PDF (503
 * without Chrome). A payslip that is not theirs reads as not there.
 */
export const GET = withApi<{ lineId: string }>(
  { auth: "user", rateLimit: { action: "my-work:payslips:pdf", preset: "moderate" } },
  async ({ request, session, params }) => {
    await assertHrOn();
    const { locale } = validateQuery(request, MyPayslipQuerySchema);
    const self = { userId: session.user.id, name: session.user.name || session.user.email, audit: createAuditContext(request, session) };
    const { filename, pdf } = await myPayslipPdf(self, params.lineId, { locale });
    return new Response(new Uint8Array(pdf), {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" },
    });
  },
);

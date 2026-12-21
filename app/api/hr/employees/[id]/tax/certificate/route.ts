import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { taxCertificatePdf } from "@/lib/hr/tax";
import { TaxCertificateQuerySchema } from "@/lib/hr/tax-schemas";

/** GET /api/hr/employees/{id}/tax/certificate — the year's tax deduction certificate as a PDF (503 without Chrome). */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:tax:certificate", preset: "moderate" } },
  async ({ request, params, session }) => {
    await assertHrOn();
    await assertHrFeature("tax");
    const query = validateQuery(request, TaxCertificateQuerySchema);
    const { filename, pdf } = await taxCertificatePdf(params.id, query, accountingActorOf(request, session));
    return new Response(new Uint8Array(pdf), {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" },
    });
  },
);

import { withApi } from "@/lib/api/handler";
import { ValidationError } from "@/lib/api/errors";
import { readFormBody } from "@/lib/api/form-body";
import { successResponse } from "@/lib/api/response";
import { storeClaimReceipt } from "@/lib/hr/expense-claims";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/**
 * POST /api/my-work/claims/receipt — a receipt (photo or PDF) stored privately; the claim form then
 * carries what this returns. Opened only through the claim it is put on.
 */
export const POST = withApi(
  {
    auth: "user",
    rateLimit: { action: "my-work:claims:receipt-upload", preset: "moderate" },
    demo: "allow",
  },
  async ({ request }) => {
    await assertHrOn();
    await assertHrFeature("claims");
    const formData = await readFormBody(request);
    const file = formData.get("file");
    if (!(file instanceof File)) throw new ValidationError("No file provided");
    const receipt = await storeClaimReceipt({ bytes: Buffer.from(await file.arrayBuffer()), name: file.name, contentType: file.type || "application/octet-stream" });
    return successResponse({ receipt });
  },
);

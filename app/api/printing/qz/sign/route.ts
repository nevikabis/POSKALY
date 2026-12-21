import { createSign } from "node:crypto";
import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { ValidationError } from "@/lib/api/errors";
import { validateBody } from "@/lib/api/validate";
import { qzTrayPem } from "@/lib/printing/qz-signing";

/**
 * POST /api/printing/qz/sign — QZ Tray request signing.
 *
 * qz-tray hashes `{call, params, timestamp}` with SHA-256 and hands over only
 * the hex digest, so the server cannot see what it signs: this route is an
 * RSA signing oracle for whoever reaches it. Three things contain that:
 *
 *   1. `pos.access`: a workstation that trusts this app's QZ certificate runs
 *      whatever it signs, so the caller must be someone allowed at a till.
 *   2. The payload must look exactly like the digest qz-tray produces, so the
 *      route is no generic signing service for another protocol that accepts
 *      an RSA-SHA512 signature over chosen bytes.
 *   3. A per-person rate limit: a real till signs a handful of requests per
 *      print job.
 *
 * Allowed on a demo: signing a print job changes nothing.
 */
const SignSchema = z.object({
  // qz-tray 2.x: lowercase SHA-256 hex of the stringified call object.
  request: z.string().regex(/^[a-f0-9]{64}$/, "Expected a SHA-256 hex digest from QZ Tray"),
});

export const POST = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "printing:qz:sign", preset: "moderate" }, demo: "allow" },
  async ({ request }) => {
    const key = qzTrayPem("QZ_TRAY_PRIVATE_KEY");
    if (!key) throw new ValidationError("QZ Tray signing is not configured. Add QZ_TRAY_PRIVATE_KEY.");
    const body = await validateBody(request, SignSchema);
    const signer = createSign("RSA-SHA512");
    signer.update(body.request, "utf8");
    signer.end();
    return Response.json({ signature: signer.sign(key, "base64") });
  },
);

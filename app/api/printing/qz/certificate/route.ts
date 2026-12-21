import { withApi } from "@/lib/api/handler";
import { ValidationError } from "@/lib/api/errors";
import { qzTrayPem } from "@/lib/printing/qz-signing";

/**
 * GET /api/printing/qz/certificate — the certificate QZ Tray on a till's
 * computer trusts this app by (`QZ_TRAY_CERTIFICATE`). Only someone who works
 * the till asks for it: the same audience as the signing route it pairs with.
 */
export const GET = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "printing:qz:certificate", preset: "moderate" } },
  async () => {
    const certificate = qzTrayPem("QZ_TRAY_CERTIFICATE");
    if (!certificate) {
      throw new ValidationError("QZ Tray is not configured. Add QZ_TRAY_CERTIFICATE and QZ_TRAY_PRIVATE_KEY.");
    }
    return new Response(certificate, {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store, private" },
    });
  },
);

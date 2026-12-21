import { NextResponse, type NextRequest } from "next/server";
import { handleChannelWebhook } from "@/lib/hotel/channels/inbound";

/**
 * BT port wave 9: the channel manager's webhook (posmic `POST /api/v1/public/pay/hotel-channel/:token`), no session. The body
 * is read as received: the provider signs the raw bytes, and core checks the signature before any write.
 */

const BODY_LIMIT = 256 * 1024;

function fail(status: number, code: string, message: string) {
  return NextResponse.json({ success: false, code, message }, { status, headers: { "cache-control": "no-store" } });
}

export async function POST(request: NextRequest, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  const rawBody = await request.text();
  if (rawBody.length > BODY_LIMIT) return fail(413, "PAYLOAD_TOO_LARGE", "The message is too large.");
  const signature = request.headers.get("x-channel-signature") ?? request.headers.get("x-signature");
  const result = await handleChannelWebhook({ token, rawBody, signature });
  if (result.status === 401) return fail(401, "AUTHENTICATION_ERROR", "The signature does not match this connection's webhook secret.");
  if (result.status === 400) return fail(400, "VALIDATION_ERROR", "The message could not be read.");
  if (result.status === 404) return fail(404, "NOT_FOUND", "Webhook not found");
  if (result.status === 503) return fail(503, "SERVICE_UNAVAILABLE", "Try again later.");
  return NextResponse.json(
    { success: true, data: { received: true, outcome: result.outcome, reservationId: result.reservationId ?? null } },
    { headers: { "cache-control": "no-store" } },
  );
}

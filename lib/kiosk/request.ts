import "server-only";

import { NextRequest } from "next/server";
import { AuthenticationError, AuthorizationError, handleApiError } from "@/lib/api/errors";
import { rateLimitByIP } from "@/lib/api/rate-limit-middleware";
import { KIOSK_DEVICE_COOKIE, requireKioskDevice } from "./kiosk-auth";
import type { KioskDeviceDto, KioskKind } from "./contracts";

/** Read the httpOnly device credential; it never crosses a client/server DTO boundary. */
export async function requireKiosk(request: NextRequest, options: { kind?: KioskKind } = {}): Promise<KioskDeviceDto> {
  return requireKioskDevice(request.cookies.get(KIOSK_DEVICE_COOKIE)?.value, options);
}

/** Public JSON mutations must come from this kiosk's own page, never a borrowed cookie. */
export function requireKioskSameOrigin(request: NextRequest): void {
  const origin = request.headers.get("origin");
  if (!origin || origin !== request.nextUrl.origin) {
    throw new AuthorizationError("This kiosk request must come from this device");
  }
}

/** Small public-route envelope: no staff session is loaded or accepted as device authority. */
export async function kioskRoute<T>(
  request: NextRequest,
  handler: () => Promise<T>,
  options: { mutation?: boolean; rate?: "strict" | "moderate" | "lenient" | "browse" } = {},
): Promise<T | ReturnType<typeof handleApiError>> {
  try {
    if (options.mutation) requireKioskSameOrigin(request);
    await rateLimitByIP(request, options.rate ?? "lenient");
    return await handler();
  } catch (error) {
    return handleApiError(error);
  }
}

/** A pairing error deliberately says no more than an unauthenticated device error. */
export function invalidKioskPairing(): never {
  const error = new AuthenticationError("This pairing code is invalid, expired, or no longer available");
  error.code = "KIOSK_PAIRING_INVALID";
  throw error;
}

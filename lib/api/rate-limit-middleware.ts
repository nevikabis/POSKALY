/**
 * Rate Limiting Middleware Helpers
 * Simplified helpers for applying rate limits in API routes
 */

import { NextRequest } from "next/server";
import {
  checkRateLimit,
  rateLimitPresets,
  type RateLimitPreset,
} from "@/lib/rate-limit";
import { RateLimitError } from "./errors";
import { resolveClientIp } from "@/lib/api/client-ip";
import { rateLimitMessage } from "@/lib/api/rate-limit-message";
import { resolveRateLimitPresetForIdentifier } from "@/lib/api/rate-limit-config";

export type { RateLimitPreset };

/**
 * How many times an action's limit a signed-in account gets.
 *
 * Everyone who signs in here works for the business, and their work comes in
 * bursts an anonymous caller's never does — a catalogue's images one request
 * each, a till on a busy day — so the per-user limit is the action's own
 * twenty times over: generous, never unlimited. A stolen account still runs
 * out of allowance.
 */
export const SIGNED_IN_ALLOWANCE = 20;

/**
 * The client's IP address — see `lib/api/client-ip.ts` for how the proxy
 * chain is read — or "unknown" when the headers do not establish one.
 *
 * Takes anything carrying headers, so a server component can pass
 * `{ headers: await headers() }` instead of keeping its own copy of the
 * proxy-header order.
 */
export function getClientIP(request: {
  headers: Pick<NextRequest["headers"], "get">;
}): string {
  return resolveClientIp(request.headers) ?? "unknown";
}

/**
 * Counts one request against `identifier`'s limit, with no request to word a
 * refusal from: the caller words it. Null when the request is allowed, or
 * when the business has rate limiting off.
 */
export async function countRequest(
  identifier: string,
  preset: RateLimitPreset = "lenient",
  allowance = 1,
): Promise<{ resetIn: number } | null> {
  const resolved = resolveRateLimitPresetForIdentifier(identifier, preset);
  if (!resolved) return null;
  const config = rateLimitPresets[resolved];
  const result = await checkRateLimit(identifier, {
    ...config,
    max: config.max * allowance,
  });
  return result.allowed ? null : { resetIn: result.resetIn };
}

/**
 * Apply rate limiting with the given identifier and preset
 * @throws RateLimitError if rate limit exceeded
 */
async function applyRateLimit(
  request: NextRequest,
  identifier: string,
  preset: RateLimitPreset = "lenient",
  allowance = 1,
): Promise<void> {
  const refusal = await countRequest(identifier, preset, allowance);
  if (refusal) {
    throw new RateLimitError(
      await rateLimitMessage(request, refusal.resetIn),
      refusal.resetIn,
    );
  }
}

function getRequestRateLimitScope(request: NextRequest): string {
  const req = request as NextRequest & {
    nextUrl?: { pathname?: string };
    url?: string;
  };
  const method = req.method || "UNKNOWN";

  if (req.nextUrl?.pathname) {
    return `${method}:${req.nextUrl.pathname}`;
  }

  if (req.url) {
    try {
      return `${method}:${new URL(req.url).pathname}`;
    } catch {
      // Fall through to the stable fallback below.
    }
  }

  return `${method}:/unknown`;
}

/**
 * Rate limit by IP address
 * Use for public endpoints or when user is not authenticated. `allowance`
 * multiplies the preset where one address is many people by design (an
 * office behind one NAT).
 */
export async function rateLimitByIP(
  request: NextRequest,
  preset: RateLimitPreset = "lenient",
  allowance = 1,
): Promise<void> {
  const ip = getClientIP(request);
  const scope = getRequestRateLimitScope(request);
  await applyRateLimit(request, `ip:${ip}:${scope}`, preset, allowance);
}

/**
 * Rate limit by user ID and action
 * Use for authenticated endpoints to track per-user limits. A signed-in
 * account gets `SIGNED_IN_ALLOWANCE` times the preset.
 */
export async function rateLimitByUser(
  request: NextRequest,
  userId: string,
  action: string,
  preset: RateLimitPreset = "moderate",
  allowance = SIGNED_IN_ALLOWANCE,
): Promise<void> {
  await applyRateLimit(request, `user:${userId}:${action}`, preset, allowance);
}

/**
 * Rate limit by a paired device's id and action (a kitchen screen), for the calls a device makes with no one signed in.
 * Several devices behind one address (a kitchen's router) each get the preset to themselves instead of sharing the
 * address's; the device's own id is no one's account, so it gets no signed-in allowance.
 */
export async function rateLimitByDevice(
  request: NextRequest,
  deviceId: string,
  action: string,
  preset: RateLimitPreset = "moderate",
): Promise<void> {
  await applyRateLimit(request, `device:${deviceId}:${action}`, preset);
}

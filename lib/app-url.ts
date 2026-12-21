const DEFAULT_APP_URL = "http://localhost:3000";

/**
 * The configured public origin without a trailing slash, for links built
 * outside a request (notification payloads, emails, background jobs) and for
 * any link that is stored or sent to someone else.
 */
export function appBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL || DEFAULT_APP_URL).replace(/\/$/, "");
}

/**
 * Whether a hostname belongs to a private network — the ranges a router
 * hands out at home or in an office, plus loopback. Used to widen the
 * trusted origins for LAN testing; anything routable from the internet
 * answers false.
 */
export function isPrivateNetworkHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "[::1]" || host === "::1") return true;
  // A name, not an address (a tunnel or a staging domain): not our call.
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return false;
  const [a, b] = host.split(".").map(Number);
  if (a === 127 || a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 169.254.0.0/16 — link-local, what a device picks with no DHCP.
  if (a === 169 && b === 254) return true;
  return false;
}

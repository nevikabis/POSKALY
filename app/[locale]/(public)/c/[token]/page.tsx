import { headers } from "next/headers";
import { CLIENT_IP_HEADER } from "@/lib/api/client-ip";
import { portalView } from "@/lib/customers/portal";
import { checkRateLimit, rateLimitPresets } from "@/lib/rate-limit";
import { PortalContent, PortalUnavailable } from "./portal-content";

interface PageProps {
  params: Promise<{ locale: string; token: string }>;
}

export const metadata = { robots: { index: false, follow: false } };

/**
 * The customer's own page (CRM 2 D8, P45), signed out, from the link a
 * receipt or a message carried. Read on the server from the sealed link
 * alone; a link out of date, revoked, or of an archived customer shows the
 * same "does not work" card, which says nothing about whom it was for.
 * Rate-limited by address, as the unsubscribe page's reads are.
 */
export default async function PortalPage({ params }: PageProps) {
  const { token } = await params;
  const address = (await headers()).get(CLIENT_IP_HEADER) || "unknown";
  const limit = await checkRateLimit(`portal:page:${address}`, rateLimitPresets.lenient);
  if (!limit.allowed) return <PortalUnavailable reason="busy" />;
  const view = await portalView(token);
  if (!view.valid) return <PortalUnavailable reason="invalid" />;
  return <PortalContent token={token} initial={view} />;
}

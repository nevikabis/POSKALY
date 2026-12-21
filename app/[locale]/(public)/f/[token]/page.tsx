import { headers } from "next/headers";
import { CLIENT_IP_HEADER } from "@/lib/api/client-ip";
import { feedbackPage } from "@/lib/customers/feedback";
import { checkRateLimit, rateLimitPresets } from "@/lib/rate-limit";
import { FeedbackContent } from "./feedback-content";

interface PageProps {
  params: Promise<{ locale: string; token: string }>;
}

export const metadata = { robots: { index: false, follow: false } };

/**
 * "How was it?" (CRM 2 P46), signed out, from the link the day-after
 * message carried. The page reads the link; the answer is posted from the
 * browser, so a link scanner that opens every link answers nothing.
 */
export default async function FeedbackPage({ params }: PageProps) {
  const { token } = await params;
  const address = (await headers()).get(CLIENT_IP_HEADER) || "unknown";
  const limit = await checkRateLimit(`feedback:page:${address}`, rateLimitPresets.lenient);
  if (!limit.allowed) return <FeedbackContent token={token} initial={{ valid: false }} busy />;
  return <FeedbackContent token={token} initial={await feedbackPage(token)} />;
}

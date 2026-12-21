import { TEST_UNSUBSCRIBE_TOKEN, unsubscribeState } from "@/lib/marketing/unsubscribe";
import { UnsubscribeContent } from "./unsubscribe-content";

interface PageProps {
  params: Promise<{ locale: string; token: string }>;
}

export const metadata = { robots: { index: false, follow: false } };

/**
 * The unsubscribe link under every offer (CRM P17), signed out. The page
 * reads only whether the link is good; the unsubscribing itself is posted
 * from the browser once the page is open, so a mail scanner that fetches
 * every link unsubscribes nobody.
 */
export default async function UnsubscribePage({ params }: PageProps) {
  const { token } = await params;
  if (token === TEST_UNSUBSCRIBE_TOKEN) return <UnsubscribeContent token={token} mode="test" channel="email" />;
  const state = await unsubscribeState(token);
  if (!state.valid) return <UnsubscribeContent token={token} mode="invalid" channel="email" />;
  return <UnsubscribeContent token={token} mode="link" channel={state.channel} />;
}

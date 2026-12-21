import { redirect } from "next/navigation";
import { getViewer } from "@/lib/access/viewer";
import { buildLoginUrl } from "@/lib/auth/return-path";
import { localeHref } from "@/lib/i18n/locale-routing";
import { homePathFor } from "@/lib/navigation/nav-features";
import { TwoFactorSetupClient } from "./setup-two-factor-content";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * Roles review 13: where someone whose role requires two-step verification
 * lands until they set it up (lib/access/page-guard.ts sends every page here,
 * lib/api/handler.ts refuses every API). Outside the app's shell: nothing
 * else is open to them yet. Anyone else is sent on to their home page.
 */
export default async function SetupTwoFactorPage({ params }: PageProps) {
  const { locale } = await params;
  const session = await getViewer();
  if (!session) redirect(await localeHref(locale, buildLoginUrl(locale, "/setup-two-factor")));
  const home = await localeHref(locale, await homePathFor(session.user));
  if (!session.user.twoFactorSetupRequired) redirect(home);

  return <TwoFactorSetupClient email={session.user.email} home={home} />;
}

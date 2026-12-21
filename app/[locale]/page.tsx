import { redirect } from "next/navigation";
import { getViewer } from "@/lib/access/viewer";
import { buildLoginUrl } from "@/lib/auth/return-path";
import { localeHref } from "@/lib/i18n/locale-routing";
import { homePathFor } from "@/lib/navigation/nav-features";

/**
 * The root of a locale is the signed-in account's home: the dashboard, the
 * till for a role set to open there (cashier dashboard audit G10), or the
 * first page of its menu for a role without the dashboard. Signing in with
 * nothing to return to lands here too, so both agree. A guest goes to sign in
 * with no way back: coming back here picks their home then.
 */
export default async function LocaleIndexPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const session = await getViewer();
  redirect(await localeHref(locale, session ? await homePathFor(session.user) : buildLoginUrl(locale)));
}

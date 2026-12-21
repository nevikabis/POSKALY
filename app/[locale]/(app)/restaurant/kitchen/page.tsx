import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { KitchenDisplay } from "@/components/restaurant/kitchen-display/kitchen-display";
import { PairActions } from "@/components/restaurant/kitchen-display/pair-screen-dialog";
import { scopeOf } from "@/lib/access/scope";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { restaurantBranches } from "@/lib/restaurant/restaurant-page";
import { readKitchenSetup } from "@/lib/restaurant/stations";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ branch?: string | string[] }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "restaurant.kitchen" });
  return { title: t("title"), robots: { index: false, follow: false } };
}

/**
 * RST7 (D-337): Restaurant → Kitchen display, a branch's kitchen tickets live (`restaurant.kitchen`; the layout above
 * answers the switched-off page while Settings → Restaurant is off). The board fills the page under the app's header, as
 * the till does, and offers the browser's full screen. RST13 (RG-11, D-371): a manager pairs a kitchen tablet from here;
 * the tablet then opens `/kitchen-screen` with no one signed in.
 */
export default async function KitchenDisplayPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "restaurant.kitchen");
  const { branches, branch } = await restaurantBranches(session.user, (await searchParams).branch);
  const setup = branch ? await readKitchenSetup(branch.id, scopeOf(session.user)) : null;
  // RST13: pairing a screen is the manager's (the routes' key: restaurant.manage).
  const pairing = branch && hasPermission(session.user.permissions, "restaurant.manage") ? <PairActions branch={branch} /> : null;
  return <KitchenDisplay key={branch?.id ?? "none"} branches={branches} branch={branch} setup={setup} extraActions={pairing} />;
}

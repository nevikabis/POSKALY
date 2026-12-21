import { redirect } from "next/navigation";
import { requirePermission } from "@/lib/access/page-guard";
import { hasFeature } from "@/lib/business-type";
import { localeHref } from "@/lib/i18n/locale-routing";
import { notFound } from "next/navigation";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT G Gym & Club (D-779): Customers → Gym and club opens its first tab the gym's features leave open. BT port wave 6: the gym type's own. */
export default async function GymIndex({ params }: PageProps) {
  const { locale } = await params;
  const first = (await hasFeature("gym.members")) ? "members" : (await hasFeature("gym.fitness")) ? "fitness" : (await hasFeature("gym.club")) ? "guests" : null;
  if (!first) notFound();
  await requirePermission(locale, ["gym.view", "gym.members", "gym.money", "gym.fitness", "gym.club", "gym.committee"]);
  redirect(await localeHref(locale, `/gym/${first}`));
}

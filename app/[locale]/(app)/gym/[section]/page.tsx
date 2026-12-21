import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { GymPage } from "@/components/gym/gym-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasFeature } from "@/lib/business-type";
import { hasPermission } from "@/lib/access/permissions";
import { GYM_SECTION_FEATURES, GYM_SECTIONS, type GymSection } from "@/lib/gym/gym-sections";

interface PageProps {
  params: Promise<{ locale: string; section: string }>;
}

/**
 * BT G Gym & Club (D-779): Customers → Gym and club, one page with a tab per area (`/gym/<section>`): members, plans,
 * deposits, plan changes, fitness, guests, events, committee and applications. The type-only features gate the pages
 * (PAGE_FEATURES `gym`, `gym/fitness`, `gym/guests`, …); a tab whose feature is off is not drawn, and its address is 404.
 */
export default async function Route({ params }: PageProps) {
  const { locale, section } = await params;
  setRequestLocale(locale);
  if (!(GYM_SECTIONS as readonly string[]).includes(section)) notFound();
  const session = await requirePermission(locale, ["gym.view", "gym.members", "gym.money", "gym.fitness", "gym.club", "gym.committee"]);
  const open = new Set((await Promise.all([...new Set(Object.values(GYM_SECTION_FEATURES))].map(async (key) => ((await hasFeature(key)) ? key : null)))).filter(Boolean));
  const shown = GYM_SECTIONS.filter((key) => open.has(GYM_SECTION_FEATURES[key]));
  if (!shown.includes(section as GymSection)) notFound();
  const can = (key: string) => hasPermission(session.user.permissions, key);
  return (
    <GymPage
      section={section as GymSection}
      sections={shown}
      can={{ members: can("gym.members"), money: can("gym.money"), fitness: can("gym.fitness"), club: can("gym.club"), committee: can("gym.committee") }}
    />
  );
}

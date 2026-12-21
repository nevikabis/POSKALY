import { getTranslations } from "next-intl/server";
import Link from "@/components/language/link";
import type { DashboardScope } from "@/lib/dashboard/dashboard-data";
import { gymDayFigures } from "@/lib/gym/reports/gym-day";

/**
 * Gym & Club fixes (D17): a gym's Home leads with its day: active members, visits today, who is in now, plans ending this week
 * (to Memberships → Ending soon) and members who owe money, each a link to where that work is done. For the branch the dashboard
 * shows, or every branch the person may see. Drawn above the shop's other widgets; Customise still arranges those.
 */
export async function GymDayWidget({ scope, locale }: { scope: DashboardScope; locale: string }) {
  const locationIds = scope.locationId ? [scope.locationId] : scope.viewer.scope.locationIds;
  const [t, figures] = await Promise.all([
    getTranslations({ locale, namespace: "gymHome" }),
    gymDayFigures({ locationIds, today: scope.clock.today, timezone: scope.clock.timezone }),
  ]);
  const tiles = [
    { id: "active", label: t("activeMembers"), value: figures.activeMembers, href: "/gym/members" },
    { id: "visits", label: t("visitsToday"), value: figures.visitsToday, href: "/gym/access/entries" },
    { id: "inside", label: t("inNow"), value: figures.inNow, href: "/gym/access" },
    { id: "ending", label: t("endingThisWeek"), value: figures.endingThisWeek, href: "/customers/memberships?tab=ending" },
    { id: "owing", label: t("owing"), value: figures.owing, href: "/accounting/receivables" },
  ];
  return (
    <section className="space-y-3" data-testid="dashboard-gym-day" aria-label={t("title")}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">{t("title")}</h2>
        <Link href="/gym/access" className="text-small font-medium text-action hover:underline">
          {t("openDesk")}
        </Link>
      </div>
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {tiles.map((tile) => (
          <Link key={tile.id} href={tile.href} className="rounded-md border bg-card p-3 hover:bg-surface-2" data-testid={`dashboard-gym-${tile.id}`}>
            <p className="text-small text-ink-3">{tile.label}</p>
            <p className="text-lg font-semibold tabular-nums">{tile.value}</p>
          </Link>
        ))}
      </div>
    </section>
  );
}

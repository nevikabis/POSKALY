import { getTranslations } from "next-intl/server";
import Link from "@/components/language/link";
import { readRestaurantHomeSummary } from "@/lib/restaurant/home-summary";

/**
 * Posmic D-817 (the 7 Dec restaurant QA, R5): Home's "Restaurant today" for a restaurant-type shop with the restaurant on: the
 * tables open now (of all), the covers of the day, what the open tabs hold and the kitchen's average time today, each a link to
 * where that work is done. Drawn above the shop's other widgets, for whoever works the floor or manages the restaurant.
 * Posify's Home is drawn on the server, so it reads lib/restaurant/home-summary.ts in place of posmic's browser reads.
 */
export async function RestaurantSummaryWidget({ branchIds, today, timezone, locale }: { branchIds: readonly string[]; today: string; timezone: string; locale: string }) {
  const [t, summary] = await Promise.all([getTranslations({ locale, namespace: "restaurantHome" }), readRestaurantHomeSummary(branchIds, today, timezone)]);
  const money = new Intl.NumberFormat(`${locale}-u-nu-latn`, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const tiles = [
    { label: t("tables"), value: t("tablesValue", { occupied: summary.occupied, tables: summary.tables }), href: "/restaurant/tables" },
    { label: t("covers"), value: String(summary.covers), hint: t("seatedNow", { count: summary.seated }), href: "/restaurant/tables" },
    { label: t("openTabs"), value: money.format(summary.openTotal), hint: t("tabsCount", { count: summary.openTabs }), href: "/restaurant/tables" },
    { label: t("kitchen"), value: summary.kitchenMinutes === null ? "—" : t("minutes", { count: summary.kitchenMinutes }), hint: t("kitchenHint"), href: "/restaurant/kitchen" },
  ];
  return (
    <section className="space-y-3" data-testid="restaurant-home-summary" aria-label={t("title")}>
      <h2 className="text-lg font-semibold">{t("title")}</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {tiles.map((tile) => (
          <Link key={tile.label} href={tile.href} className="rounded-lg border bg-card p-4 hover:bg-muted/60">
            <div className="text-sm text-muted-foreground">{tile.label}</div>
            <div className="text-2xl font-semibold tabular-nums">{tile.value}</div>
            {tile.hint ? <div className="text-xs text-muted-foreground">{tile.hint}</div> : null}
          </Link>
        ))}
      </div>
    </section>
  );
}

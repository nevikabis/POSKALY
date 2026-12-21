import { getTranslations } from "next-intl/server";
import Link from "@/components/language/link";
import type { DashboardScope } from "@/lib/dashboard/dashboard-data";
import { stockFigures } from "@/lib/dashboard/stock-data";

/**
 * Posmic POS-107 S13 (1C2): a pharmacy's strip on Home, above its other widgets: the batches that expire within 30 days (the ones
 * already past included) and the items at or below their reorder point, each a link to where that work is done. Both zero: no strip.
 * Posify's Home is drawn on the server, so this reads the stock cards' figures (lib/dashboard/stock-data.ts) in place of posmic's
 * DayStrip.
 */
export async function PharmacyDayWidget({ scope, canReport, locale }: { scope: DashboardScope; canReport: boolean; locale: string }) {
  const [t, { expiring, low }] = await Promise.all([getTranslations({ locale, namespace: "pharmacyHome" }), stockFigures(scope)]);
  if (expiring + low === 0) return null;
  const tiles = [
    { label: t("expiring"), value: expiring, href: canReport ? "/reports/inventory?report=stock-batches&status=expiring30" : "/inventory" },
    { label: t("lowStock"), value: low, href: "/inventory/low-stock" },
  ];
  return (
    <section className="space-y-3" data-testid="pharmacy-home-strip" aria-label={t("title")}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-lg font-semibold">{t("title")}</h2>
        <Link href="/inventory" className="text-sm text-muted-foreground hover:underline">
          {t("openStock")}
        </Link>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {tiles.map((tile) => (
          <Link key={tile.label} href={tile.href} className="rounded-lg border bg-card p-4 hover:bg-muted/60">
            <div className="text-sm text-muted-foreground">{tile.label}</div>
            <div className="text-2xl font-semibold tabular-nums">{tile.value}</div>
          </Link>
        ))}
      </div>
    </section>
  );
}

import { getTranslations, setRequestLocale } from "next-intl/server";
import { Banknote } from "@/components/icons/i/banknote";
import { BedDouble } from "@/components/icons/i/bed-double";
import { BarChart3 } from "@/components/icons/i/bar-chart-3";
import { Boxes } from "@/components/icons/i/boxes";
import { Briefcase } from "@/components/icons/i/briefcase";
import { Calculator } from "@/components/icons/i/calculator";
import { FileText } from "@/components/icons/i/file-text";
import { List } from "@/components/icons/i/list";
import { ScrollText } from "@/components/icons/i/scroll-text";
import { Star } from "@/components/icons/i/star";
import { Timer } from "@/components/icons/i/timer";
import { TrendingUp } from "@/components/icons/i/trending-up";
import { Truck } from "@/components/icons/i/truck";
import { UtensilsCrossed } from "@/components/icons/i/utensils-crossed";
import type { LucideIcon } from "@/components/icons/types";
import { HubList } from "@/components/common/hub-list";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { READ_ACCESS } from "@/lib/gym/gym-access";
import { Dumbbell } from "@/components/icons/i/dumbbell";
import { hiddenNavFeatures } from "@/lib/navigation/nav-features";
import { ANY_REPORT_PERMISSION, REPORT_GROUPS, REPORTS, hotelFirst, readableLinks, readableReports, withoutHotelHidden, type ReportGroup } from "@/lib/reports/report-catalog";
import { reportWordsFor, swapWord } from "@/lib/reports/hotel-report-words";
import { reportFallback } from "@/lib/reports/report-text";

interface PageProps {
  params: Promise<{ locale: string }>;
}

const GROUP_ICONS: Record<ReportGroup, LucideIcon> = {
  hotel: BedDouble,
  catering: UtensilsCrossed,
  sales: BarChart3,
  registers: Timer,
  inventory: Boxes,
  purchasing: Truck,
  profit: TrendingUp,
  finance: Banknote,
  loyalty: Star,
  hr: Briefcase,
};

const LINK_ICONS: Record<string, LucideIcon> = {
  statements: ScrollText,
  trialBalance: Calculator,
  generalLedger: List,
};

/**
 * All reports: one card per group this person may read a report of — its
 * page holds the group's reports as tabs and choices (2026-10-20) — and the
 * pages elsewhere that belong with them (G3's statements, the ledger), in
 * the catalog's group order. A link shown as a tab on its group's page (T1's
 * till report) has no card. Opens with any `reports.*` key.
 */
export default async function ReportsHubPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, ANY_REPORT_PERMISSION);
  const t = await getTranslations({ locale });
  const permissions = session.user.permissions;
  const hidden = await hiddenNavFeatures();
  // Posmic D-847: a hotel reads the shared groups in its own words, its Hotel group first, without another business's reports.
  const words = reportWordsFor(hidden.includes("notHotel"));
  const known = (key: string) => t.has(key as never) || reportFallback(key) !== key;
  const text = (raw: string) => {
    const key = swapWord(raw, words, known);
    return t.has(key as never) ? t(key as never) : reportFallback(key);
  };
  const cards = hotelFirst(REPORT_GROUPS, hidden).flatMap((group) => {
    const reports = withoutHotelHidden(readableReports(permissions, group, hidden), hidden);
    // The card lists what is inside (`<group>All`) only to someone who may read all of it.
    const all = `reports.groups.${group}All`;
    const readsAll = reports.length === REPORTS.filter((entry) => entry.group === group).length && (t.has(all as never) || reportFallback(all) !== all);
    return [
      ...(reports.length > 0
        ? [{ id: `group-${group}`, href: `/reports/${group}`, icon: GROUP_ICONS[group], title: text(`reports.groups.${group}`), description: text(readsAll ? all : `reports.groups.${group}Body`) }]
        : []),
      ...readableLinks(permissions, group)
        .filter((link) => !link.tab)
        .map((link) => ({
          id: link.key,
          href: link.href,
          icon: LINK_ICONS[link.key] ?? FileText,
          title: text(`nav.${link.key}`),
          description: text(`reports.links.${link.key}.description`),
        })),
    ];
  });

  // Gym & Club fixes (D19): a gym's own group: its attendance, classes, facilities, equipment, guests and events, and the member
  // reports, on the gym reports page (Gate and attendance → Reports), for whoever reads the gym's pages.
  if (hidden.includes("notGym") && hasPermission(permissions, [...READ_ACCESS])) {
    cards.unshift({
      id: "group-gym",
      href: "/gym/access/reports",
      icon: Dumbbell,
      title: text("reports.groups.gym"),
      description: text("reports.groups.gymBody"),
    });
  }

  return (
    <PageShell data-testid="reports-hub">
      <PageHeader title={text("reports.title")} description={text("reports.subtitle")} />
      <HubList
        label={text("reports.title")}
        testIdPrefix="reports-card"
        items={cards.map(({ id, href, icon: Icon, title, description }) => ({ id, href, icon: <Icon />, title, description }))}
      />
    </PageShell>
  );
}

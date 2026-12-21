import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { AutoPartsPage } from "@/components/auto-parts/auto-parts-page";
import { OpenFeatures } from "@/components/business-type/open-features";
import { AUTO_PARTS_SECTIONS, type AutoPartsSection } from "@/lib/auto-parts/auto-parts-sections";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { hasFeature } from "@/lib/business-type";
import { requireFeaturePage } from "@/lib/business-type/page";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { normalizeTenderSettings } from "@/lib/settings/sections/tenders";

interface PageProps {
  params: Promise<{ locale: string; handle: string; section: string }>;
}

/**
 * BT P Auto Parts (D-777): Products → Auto parts, one page with a tab per area (`/auto-parts/<section>`): vehicles and
 * fitment, customers' vehicles, core deposits, fleets, diagrams, shelf labels, the wrong-fit demand and the settings. The
 * type-only features gate the pages (PAGE_FEATURES `auto-parts`, `auto-parts/cores`, `auto-parts/fleets`); a tab whose
 * feature is off is not drawn.
 */
export default async function Route({ params }: PageProps) {
  const { locale, section } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("autoparts.vehicles");
  if (!(AUTO_PARTS_SECTIONS as readonly string[]).includes(section)) notFound();
  const session = await requirePermission(locale, ["products.view", "customers.view", "sales.view"]);
  const can = (key: string) => hasPermission(session.user.permissions, key);
  const features = { cores: await hasFeature("autoparts.cores"), fleets: await hasFeature("autoparts.fleets") };
  // The pages read the shell's features (the customers' page shows the fleet only while fleets are on): hand them over, as the till does.
  // A core's refund is offered in the shop's own tenders only (posmic's shop tenders).
  const depositMethods = section === "cores" && features.cores ? normalizeTenderSettings((await getSettingsLean()).tenders).enabled : undefined;
  const open = ["autoparts.vehicles", ...(features.cores ? ["autoparts.cores"] : []), ...(features.fleets ? ["autoparts.fleets"] : [])];
  return (
    <>
      <OpenFeatures keys={open} />
      <AutoPartsPage
        section={section as AutoPartsSection}
        features={features}
        depositMethods={depositMethods}
        can={{
          editCatalogue: can("products.edit"),
          editCustomers: can("customers.edit") || can("customers.create"),
          settleCores: can("pos.return") || can("sales.edit"),
          editSettings: can("settings.inventory"),
        }}
      />
    </>
  );
}

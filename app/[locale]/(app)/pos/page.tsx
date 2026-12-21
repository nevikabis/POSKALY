import { setRequestLocale } from "next-intl/server";
import { OpenFeatures } from "@/components/business-type/open-features";
import { POSPageShell } from "@/components/pos/pos-page-shell";
import { openBusinessTypeFeatures } from "@/lib/business-type/nav";
import { requirePermission } from "@/lib/access/page-guard";
import { posPageData } from "@/lib/pos/page-data";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * The till (`pos.access`). The page resolves what only the server knows —
 * the selling settings, the seat's rights, the registers this account may
 * stand at — and the workspace picks the register per device. The service
 * worker keeps this document for an outage (public/sw.js).
 */
export default async function PosPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "pos.access");
  const [{ settings, branches }, features] = await Promise.all([posPageData(session.user), openBusinessTypeFeatures()]);
  return (
    <>
      <OpenFeatures keys={features} />
      <POSPageShell settings={settings} branches={branches} cashierName={settings.cashierName ?? session.user.name ?? null} />
    </>
  );
}

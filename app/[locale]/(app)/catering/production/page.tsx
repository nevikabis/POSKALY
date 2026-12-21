import { setRequestLocale } from "next-intl/server";
import { ProductionPage } from "@/components/catering/production/production-page";
import { cateringPageSession as requirePermission } from "@/lib/catering/catering-page-session";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * BT Catering C3 (D-807): Catering → Production: a branch's day of cooking (sessions, the printable prep sheet, ingredients
 * and shortages with their requisition, runs). Opened by `catering.view` or `catering.production` (the server answers with
 * the same keys); the `catering` module and its `catering.production` feature gate the address (C1's PAGE_FEATURES and nav).
 */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, ["catering.view", "catering.production"]);
  return <ProductionPage branches={session.shell.branches ?? []} workingBranchId={session.shell.workingBranchId ?? null} />;
}

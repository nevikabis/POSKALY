import { getTranslations, setRequestLocale } from "next-intl/server";
import { CateringReportsPage } from "@/components/catering/reports/catering-reports-page";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { cateringPageSession as requirePermission } from "@/lib/catering/catering-page-session";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT Catering C4 (D-808): Catering → Reports (`catering.reports`, the opt-in `catering` module): the strip and the five reports. */
export default async function CateringReportsRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "catering.reports", "any", { module: "catering", feature: "catering.events" });
  const t = await getTranslations({ locale, namespace: "catering.c4.reports" });
  return (
    <PageShell data-testid="catering-reports-page">
      <PageHeader title={t("title")} description={t("description")} />
      <CateringReportsPage branches={(session.shell.branches ?? []).map((branch) => ({ id: branch.id, name: branch.name }))} workingBranchId={session.shell.workingBranchId ?? null} />
    </PageShell>
  );
}

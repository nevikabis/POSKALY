import { getTranslations, setRequestLocale } from "next-intl/server";
import { EquipmentBoard } from "@/components/catering/logistics/equipment-board";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { cateringPageSession as requirePermission } from "@/lib/catering/catering-page-session";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * BT Catering C4 (D-808): Catering → Equipment: the equipment still out at events (the opt-in `catering` module and its
 * `catering.logistics` feature; read by the catering readers and `catering.reports`, a return recorded with `catering.logistics`).
 */
export default async function CateringEquipmentRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, ["catering.view", "catering.manage", "catering.logistics", "catering.reports"], "any", { module: "catering", feature: "catering.logistics" });
  const t = await getTranslations({ locale, namespace: "catering.c4.equipment" });
  return (
    <PageShell data-testid="catering-equipment-page">
      <PageHeader title={t("title")} description={t("description")} />
      <EquipmentBoard
        branches={(session.shell.branches ?? []).map((branch) => ({ id: branch.id, name: branch.name }))}
        workingBranchId={session.shell.workingBranchId ?? null}
        canReturn={hasPermission(session.user.permissions, "catering.logistics")}
      />
    </PageShell>
  );
}

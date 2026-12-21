import { requirePermission } from "@/lib/access/page-guard";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { activeAccounts } from "@/lib/accounting/chart";
import { AccountingSettingsContent } from "./accounting-content";

interface PageProps {
  params: Promise<{ locale: string }>;
}

export default async function Page({ params }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, "settings.accounting");
  const [branches, accounts] = await Promise.all([
    visibleBranches({ locationIds: null, registerIds: null }),
    activeAccounts({ subtypes: ["cash", "bank"] }),
  ]);
  return <AccountingSettingsContent options={{ branches: branches.map((branch) => ({ id: branch._id, name: branch.name })), accounts }} />;
}

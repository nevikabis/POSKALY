import { setRequestLocale } from "next-intl/server";
import { ContractList } from "@/components/customers/contracts/contract-list";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { contractListPageData } from "@/lib/customers/contract-page-data";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Customers → Contracts (CG-43, D-496): read with customers.view, written with customers.contracts. */
export default async function ContractsPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "customers.view");
  const rows = await contractListPageData();
  return <ContractList rows={rows} canWrite={hasPermission(session.user.permissions, "customers.contracts")} />;
}

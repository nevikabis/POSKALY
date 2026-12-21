import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { ContractDetail } from "@/components/customers/contracts/contract-detail";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { contractPageData } from "@/lib/customers/contract-page-data";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** One customer contract (CG-43, D-496). Another business's id, or none, is a 404. */
export default async function ContractPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "customers.view");
  const contract = await contractPageData(id);
  if (!contract) notFound();
  return <ContractDetail contract={contract} canWrite={hasPermission(session.user.permissions, "customers.contracts")} />;
}

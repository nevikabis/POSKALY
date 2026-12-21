import { setRequestLocale } from "next-intl/server";
import { ContractForm } from "@/components/customers/contracts/contract-form";
import { requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Customers → Contracts → New (CG-43, D-496): written as a draft, for customers.contracts. */
export default async function NewContractPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requirePermission(locale, "customers.contracts");
  return <ContractForm />;
}

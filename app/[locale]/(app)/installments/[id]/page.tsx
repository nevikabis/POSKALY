import { requireFeature } from "@/lib/port-shims/page-feature";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { ContractRecord } from "@/components/installments/contract-record";
import { requirePermission } from "@/lib/access/page-guard";
import { isValidId as isRecordId } from "@/lib/ids";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** An installment contract (CG3 W3-T2, IN2): read with installments.view; each action its own permission, from the contract's `can`. */
export default async function InstallmentContractRoute({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  await requireFeature("installments");
  await requirePermission(locale, "installments.view");
  if (!isRecordId(id)) notFound();
  return <ContractRecord id={id} />;
}

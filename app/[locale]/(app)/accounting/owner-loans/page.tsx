import { setRequestLocale } from "next-intl/server";
import { OwnerLoansView } from "@/components/accounting/owner-loans";
import { requirePermission } from "@/lib/access/page-guard";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { listLoans, listOwnerMoney, ownerLoansFormOptions } from "@/lib/accounting/owner-loans";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
const dayOf = (value: string | string[] | undefined) => {
  const day = first(value);
  return day && DAY.test(day) ? day : undefined;
};

/**
 * Money in and out → Owner's money and loans (Money review gap 16): the
 * owner's money put in and taken out, and the loans the business received
 * with their repayments, for a period (all time by default).
 */
export default async function OwnerLoansPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "accounting.view");
  const viewer = accountingViewerOf(session.user);
  const query = await searchParams;
  const tab = first(query.tab) === "loans" ? "loans" : "owner";
  const from = dayOf(query.from);
  const to = dayOf(query.to);
  const [ownerMoney, loans, options] = await Promise.all([listOwnerMoney({ from, to }, viewer), listLoans({ from, to, status: "all" }, viewer), ownerLoansFormOptions(viewer)]);
  return (
    <OwnerLoansView
      tab={tab}
      period={{ from: from ?? "", to: to ?? "" }}
      ownerMoney={ownerMoney}
      loans={loans}
      options={options}
      focusLoanId={first(query.loan) ?? null}
      search={first(query.search) ?? ""}
    />
  );
}

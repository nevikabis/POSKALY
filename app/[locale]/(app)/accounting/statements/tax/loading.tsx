import { StatementSkeleton } from "@/components/accounting/statements/statement-skeleton";

/** The tax report: the header, the pickers, three figures, the rates. */
export default function TaxReportLoading() {
  return <StatementSkeleton cards={3} />;
}

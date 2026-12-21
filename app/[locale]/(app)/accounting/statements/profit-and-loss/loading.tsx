import { StatementSkeleton } from "@/components/accounting/statements/statement-skeleton";

/** The profit and loss: the header, the pickers, four figures, the accounts. */
export default function ProfitAndLossLoading() {
  return <StatementSkeleton cards={4} />;
}

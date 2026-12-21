import { StatementSkeleton } from "@/components/accounting/statements/statement-skeleton";

/** The books check: the header, four figures, the findings. */
export default function ReliabilityLoading() {
  return <StatementSkeleton cards={4} />;
}

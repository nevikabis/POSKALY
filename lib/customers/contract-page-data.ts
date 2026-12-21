import "server-only";
import { NotFoundError } from "@/lib/api/errors";
import { isRecordId } from "@/lib/catalog/page-reads";
import { listContracts, readContract } from "@/lib/customers/contracts/contract-store";
import type { ContractListRow, CustomerContract } from "@/components/customers/contracts/contract-ui";

/**
 * BT port wave 3: posmic's contract page reads (apps/web lib/customers/contract-page-data.ts), from the store rather
 * than the native routes; the pages check `customers.view` first.
 */

/** Every contract of the business, archived ones too (the list's tabs filter them), the latest changed first. */
export async function contractListPageData(): Promise<ContractListRow[]> {
  return (await listContracts({ status: "all", page: 1, limit: 200 })).items as unknown as ContractListRow[];
}

/** One contract, or null for none (an id that is no record id, or a 404). */
export async function contractPageData(id: string): Promise<CustomerContract | null> {
  if (!isRecordId(id)) return null;
  return (readContract(id) as Promise<unknown> as Promise<CustomerContract>).catch((error: unknown) => {
    if (error instanceof NotFoundError) return null;
    throw error;
  });
}

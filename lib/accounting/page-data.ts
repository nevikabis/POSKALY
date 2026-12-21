import "server-only";

import type { AccountingViewer } from "@/lib/accounting/accounting-actor";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { moneyAccountOptions } from "@/lib/accounting/money-accounts";
import { findCustomerForSale } from "@/lib/customers/customers";
import { customerDeliveryReady } from "@/lib/receivables/customer-notices";
import { receivablesAging } from "@/lib/receivables/statements";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * What the accounting pages read before they draw, as plain data, so the
 * pages themselves never reach the database.
 */

/** Accounting → Customer receipts → New: the branches and money accounts, and the customer it starts with. */
export async function newReceiptPageData(viewer: AccountingViewer, customerId: string | null) {
  const [{ timezone, currency }, locations, accounts, customer] = await Promise.all([
    accountingContext(),
    visibleBranches(viewer.scope),
    moneyAccountOptions({ scope: viewer.scope }),
    customerId ? findCustomerForSale(customerId) : Promise.resolve(null),
  ]);
  return {
    timezone,
    currency,
    locations,
    accounts,
    defaultCustomer: customer ? { id: customer.id, name: customer.name, phone: customer.phone || undefined, due: customer.balances?.due ?? 0 } : null,
  };
}

/** Accounting → Receivables: the aging at a branch (or all the viewer's) on a day, the branches, and how a notice could go out. */
export async function receivablesPageData(viewer: AccountingViewer, options: { locationId: string | null; asOfDay: string | null }) {
  const [aging, locations, settings] = await Promise.all([
    receivablesAging(viewer, options),
    visibleBranches(viewer.scope),
    getSettingsLean(),
  ]);
  return { aging, locations, delivery: customerDeliveryReady(settings) };
}

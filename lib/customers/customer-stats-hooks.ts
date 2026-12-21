import "server-only";

import { recomputeCustomerBranchStats } from "@/lib/customers/customer-stats";
import { registerSaleHooks } from "@/lib/sales/sale-hooks";

/**
 * A customer's purchase figures (docs/CRM_PLAN.md P10) on the sale's
 * lifecycle, each inside the event's own transaction: a sale (POS or back
 * office, online or replayed from an offline till), a return and a void
 * rebuild the customer's row at the branch the event happened at from the
 * documents (lib/customers/customer-stats.ts). A return counts at the branch
 * that took it, which may not be the sale's. A walk-in has no figures.
 */
registerSaleHooks({
  name: "customerStats",
  onSale: {
    async inTransaction({ sale, tx }) {
      if (sale.customerId) await recomputeCustomerBranchStats(tx, sale.customerId, sale.locationId);
    },
  },
  onReturn: {
    async inTransaction({ saleReturn, tx }) {
      if (saleReturn.customerId) await recomputeCustomerBranchStats(tx, saleReturn.customerId, saleReturn.locationId);
    },
  },
  onVoid: {
    async inTransaction({ sale, tx }) {
      if (sale.customerId) await recomputeCustomerBranchStats(tx, sale.customerId, sale.locationId);
    },
  },
});

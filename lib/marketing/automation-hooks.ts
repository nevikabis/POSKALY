import "server-only";

import { afterResponse } from "@/lib/after-response";
import { tierUpAfterSale } from "@/lib/marketing/automations";
import { registerSaleHooks } from "@/lib/sales/sale-hooks";

/**
 * CRM §4.8 "tier up": once a sale with a customer has committed (its points
 * earned and their lifetime points moved, in the loyalty hook), whether it
 * moved them up a tier, and if so their congratulations. After the response:
 * the till never waits on a text going out.
 */
registerSaleHooks({
  name: "marketing-automations",
  onSale: {
    async afterCommit({ sale, now }) {
      const customerId = sale.customerId;
      if (!customerId) return;
      afterResponse(() => tierUpAfterSale({ customerId, saleId: sale._id, now }));
    },
  },
});

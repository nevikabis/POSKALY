import "server-only";

import { registerSaleHooks } from "@/lib/sales/sale-hooks";
import { refundLabItemsOfReturn, unbillLabItemsOfVoid } from "./lab-orders";

/**
 * CLN-B (D-942): a clinic's tests on the sale's lifecycle (sales/sale-hooks.ts), each inside the return's or the void's own
 * transaction (lab-orders.ts has the rules):
 * - a return: each returned unit of a line that charged a test refunds that test (the Lab page shows it refunded; result and
 *   release answer 409);
 * - a void: the sale charged nothing, so its tests go back to "To bill".
 * Billing itself stays in the sale's transaction (lib/appointments/sale-hooks.ts finds the patient's orders). A shop without
 * lab orders reads one indexed query that finds nothing. Registered from `lib/sales/tender-modules.ts` (Clinic port B).
 */
registerSaleHooks({
  name: "clinic-lab",
  onReturn: {
    async inTransaction({ saleReturn, tx, now }) {
      await refundLabItemsOfReturn(tx, saleReturn, now);
    },
  },
  onVoid: {
    async inTransaction({ sale, tx, now }) {
      await unbillLabItemsOfVoid(tx, sale._id, now);
    },
  },
});

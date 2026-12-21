import { registerSaleHooks } from "../../sales/sale-hooks";
import { accrueSaleSchemes, postSaleSchemeEntries, reverseReturnSchemes, reverseVoidedSaleSchemes } from "./scheme-accruals";

/**
 * BT W3 Wholesale (D-765): supplier schemes on the sale's lifecycle (scheme-accruals.ts has the rules). Registered from
 * sales/tender-modules.ts. Each write is inside the sale's, the return's or the void's own transaction; the journals are
 * posted after the commit (queued in the transaction inside a request).
 */
registerSaleHooks({
  name: "supplier-schemes",
  onSale: {
    async inTransaction({ sale, tx }) {
      await accrueSaleSchemes(sale, tx);
    },
    async afterCommit({ sale }) {
      await postSaleSchemeEntries(sale._id);
    },
  },
  onReturn: {
    async inTransaction({ sale, saleReturn, tx }) {
      await reverseReturnSchemes(sale, saleReturn, tx);
    },
    async afterCommit({ sale }) {
      await postSaleSchemeEntries(sale._id);
    },
  },
  onVoid: {
    async inTransaction({ sale, tx, now }) {
      await reverseVoidedSaleSchemes(sale, tx, now);
    },
    async afterCommit({ sale }) {
      await postSaleSchemeEntries(sale._id);
    },
  },
});

export {};

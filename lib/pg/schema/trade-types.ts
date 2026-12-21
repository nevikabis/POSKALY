import { sql } from "drizzle-orm";
import { check, integer, text, uniqueIndex, type AnyPgColumn } from "drizzle-orm/pg-core";
import { priceLists } from "./price-lists";
import { idPk, idRef, money, timestamps, table } from "../columns";

/** BT port wave 1 (posmic price-policy.ts): the terms a customer trade type carries. `price_list_id` references price lists (wave 2). */

export const tradeTypeTerms = table(
  "trade_type_terms",
  {
    _id: idPk(),
    /** A key of the shop's type's vocabulary ("dealer", "contractor", "garage") or one of the shop's own. */
    tradeType: text().notNull(),
    priceListId: idRef().references((): AnyPgColumn => priceLists._id, { name: "trade_type_terms_price_list_id_fkey" }),
    creditLimit: money(),
    paymentTermsDays: integer(),
    ...timestamps(),
  },
  (t) => [
    check("trade_type_terms_trade_type_check", sql`${t.tradeType} ~ '^[a-z][a-z0-9_]{0,39}$'`),
    check("trade_type_terms_credit_limit_check", sql`${t.creditLimit} is null or ${t.creditLimit} >= 0`),
    check("trade_type_terms_payment_terms_check", sql`${t.paymentTermsDays} is null or ${t.paymentTermsDays} between 0 and 3650`),
    uniqueIndex("trade_type_terms_trade_type_key").on(t.tradeType),
  ],
);

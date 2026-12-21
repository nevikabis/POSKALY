/**
 * How money is taken or paid outside a sale's own tenders: a customer's
 * receipt against their dues, a supplier's payment (G2). The four tender
 * kinds that move real money (T1's `cash`, `card`, `bank`, `manual`); the
 * balances a customer holds (store credit, points, gift cards) are not a way
 * to pay a due here.
 *
 * Client-safe: the receipt forms offer these.
 */
export const MONEY_METHODS = ["cash", "card", "bank", "manual"] as const;
export type MoneyMethod = (typeof MONEY_METHODS)[number];

/** The subtypes an account must have to hold money (a till's cash, a bank). */
export const MONEY_ACCOUNT_SUBTYPES = ["cash", "bank"] as const;

/** Whether a document's status still counts (a reversed receipt, payment or transfer does not). */
export const POSTED_STATUSES = ["posted", "reversed"] as const;
export type PostedStatus = (typeof POSTED_STATUSES)[number];

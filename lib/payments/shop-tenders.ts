/** The wallets that work in one market alone, by the currency they pay in. */
const WALLET_CURRENCY: Readonly<Record<string, string>> = { bkash: "BDT", nagad: "BDT", rocket: "BDT" };

/** The ways to pay a shop switches on or off one by one (`manual` is "Other"); any other is offered wherever the form takes it. */
const SWITCHED = ["cash", "card", "bank", "bkash", "nagad", "manual"];

/** Of the ways a form can record, those that work in the shop's currency: an Ethiopian shop is not offered Bangladesh's wallets. */
export function tendersOfCurrency<Tender extends string>(accepted: readonly Tender[], currency: string | null | undefined): Tender[] {
  return accepted.filter((tender) => !WALLET_CURRENCY[tender] || !currency || WALLET_CURRENCY[tender] === currency.toUpperCase());
}

/**
 * Of the ways a form can record, those the shop switched on: none when it switched on none of them, since a way it does not take is
 * never offered. Only with its settings unread (`payWays` absent), what its currency allows. Pure.
 */
export function tendersOfShop<Tender extends string>(accepted: readonly Tender[], { currency, payWays }: { currency: string | null | undefined; payWays: readonly string[] | null | undefined }): Tender[] {
  const local = tendersOfCurrency(accepted, currency);
  if (!payWays) return local;
  return local.filter((tender) => !SWITCHED.includes(tender) || payWays.includes(tender));
}

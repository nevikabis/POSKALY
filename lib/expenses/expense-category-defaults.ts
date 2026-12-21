/**
 * The expense categories a new install starts with (main-app's list).
 *
 * Here a category IS an expense account: a custom account under the
 * system `operating_expense` account, which the business may rename,
 * renumber, add to or switch off in the chart like any other. These are
 * only the first ones, created once (`ensureExpenseCategories`); after that
 * the chart is the business's. Bank charges are the system `bank_charges`
 * account, offered beside them.
 *
 * main-app's "Stock purchases" is not here: stock comes in through a goods
 * receipt (inventory), never as an expense, which would charge the profit
 * twice (main-app's own lesson: once on the way in, again as cost of goods).
 *
 * Client-safe: the screens translate a category the business has not
 * renamed (`expenses.categories.<key>`) and search by its keywords.
 */
export const DEFAULT_EXPENSE_CATEGORIES = [
  { key: "premises", code: "6010", name: "Rent & utilities", keywords: "rent lease office shop warehouse electricity water gas internet insurance" },
  { key: "people", code: "6020", name: "Salaries & wages", keywords: "salary wages payroll staff employee contractor freelancer bonus" },
  { key: "marketing", code: "6030", name: "Marketing & advertising", keywords: "ads facebook meta google promotion leaflet banner sponsorship" },
  { key: "software", code: "6040", name: "Software & subscriptions", keywords: "software subscription saas domain hosting app licence license" },
  { key: "shipping_supplies", code: "6050", name: "Packaging & delivery", keywords: "packaging bags boxes courier postage delivery shipping" },
  { key: "professional", code: "6060", name: "Professional services", keywords: "accountant lawyer legal consultant audit bookkeeping" },
  { key: "equipment", code: "6070", name: "Equipment & repairs", keywords: "equipment repair maintenance furniture printer computer device" },
  { key: "travel", code: "6080", name: "Travel & meals", keywords: "transport taxi fuel travel hotel food meals" },
  { key: "taxes", code: "6090", name: "Taxes & licences", keywords: "tax duty trade licence government fee" },
  { key: "other", code: "6099", name: "Other expenses", keywords: "misc miscellaneous other" },
] as const;

export type DefaultExpenseCategoryKey = (typeof DEFAULT_EXPENSE_CATEGORIES)[number]["key"];

/** The default a category still is (by its unchanged English name), for its translation and keywords. */
export function defaultExpenseCategoryOf(account: { name: string; isSystem?: boolean }) {
  if (account.isSystem) return null;
  return DEFAULT_EXPENSE_CATEGORIES.find((entry) => entry.name === account.name) ?? null;
}

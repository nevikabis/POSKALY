/**
 * D-847 (a hotel's Reports tab): the shared reports' words a hotel reads in its own (the type-only feature `hotel.pms`):
 * a customer is a guest (or a company on credit), a register is a counter or an outlet (the front desk, the bar, the
 * restaurant), a drawer session a shift. Each entry swaps a text key for the hotel's (`reports.hotelWords.*`); the reports,
 * their keys, addresses and files are unchanged. A language without the hotel's words reads its own (`swapWord`).
 */
export const HOTEL_REPORT_WORDS: Readonly<Record<string, string>> = {
  "reports.groups.salesBody": "reports.hotelWords.salesBody",
  "reports.groups.registers": "reports.hotelWords.registers",
  "reports.groups.registersBody": "reports.hotelWords.registersBody",
  "reports.groups.financeBody": "reports.hotelWords.financeBody",
  "reports.list.salesByCustomer.title": "reports.hotelWords.salesByCustomer",
  "reports.list.salesByRegister.title": "reports.hotelWords.salesByRegister",
  "reports.list.registerSessions.title": "reports.hotelWords.registerSessions",
  "reports.list.registerSessions.description": "reports.hotelWords.registerSessionsBody",
  "reports.list.customerStatement.title": "reports.hotelWords.customerStatement",
  "reports.list.receivablesAging.title": "reports.hotelWords.receivablesAging",
  "reports.ui.options.groupBy.customer": "reports.hotelWords.guest",
  "reports.ui.options.groupBy.customerGroup": "reports.hotelWords.guestGroup",
  "reports.ui.options.groupBy.register": "reports.hotelWords.counter",
  "reports.ui.options.contacts.customers": "reports.hotelWords.guestsAndCompanies",
  "reports.columns.customer": "reports.hotelWords.guest",
  "reports.columns.register": "reports.hotelWords.counter",
};

/** The words a page reads: a hotel's, or none. */
export function reportWordsFor(hotel: boolean): Readonly<Record<string, string>> | undefined {
  return hotel ? HOTEL_REPORT_WORDS : undefined;
}

/** The key to read: the hotel's word where there is one and the language has it (else the language's own word). */
export function swapWord(key: string, words: Readonly<Record<string, string>> | undefined, has: (key: string) => boolean): string {
  const swapped = words?.[key];
  return swapped && (has(swapped) || !has(key)) ? swapped : key;
}

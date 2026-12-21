import "server-only";

import { sql } from "drizzle-orm";
import { businessMonth, monthBounds } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { readGiftCardSettings } from "@/lib/gift-cards/gift-cards";
import { GIFT_CARD_SOURCES, type GiftCardSource } from "@/lib/gift-cards/gift-card-issue";
import { getDb } from "@/lib/pg/client";
import { locationNames } from "@/lib/reports/report-names";

/**
 * The gift card report R1 places in the reports hub (PLAN §4.3-ক): cards
 * issued, reloaded, spent, given back, voided and lapsed in a period, and
 * what the cards still hold — the liability G1 books as
 * `gift_card_liability`. Every figure is read from the append-only
 * `gift_card_transactions` rows.
 *
 * - **One block per currency** (R8, G8). A card keeps the currency it was
 *   issued in and the till only takes it in that currency, so amounts in two
 *   currencies are never added together. The business's currency comes
 *   first; another appears when its cards moved in the period or still hold
 *   money. The top-level figures are the business currency's block.
 * - **Spent and given back** (R9, G9): `spent` is what sales paid with cards
 *   (`redeem`), `givenBack` what a return or a void of such a sale put back
 *   on them (`refund`); `redeemed` is the first less the second.
 * - **Voided by hand or taken back** (R9): a manager's void (`manual-void:`
 *   key) apart from the value a sale's void or a return took back.
 * - **Issued by source** (R6): sold at the till, given from the back office,
 *   imported. `expired` is breakage (R7), off by default.
 * - **Per branch** (R9, G10): what each branch's sales put on cards (issued
 *   and reloaded, less what their voids and returns took back) against what
 *   its tills took off them (spent less given back), by the `location_id` on
 *   the rows. The net is negative where cards sold elsewhere were spent
 *   here. Back-office and imported cards, manual voids and breakage belong to
 *   no branch: the business-wide `outstanding` is the liability.
 *
 * `outstanding` is what the cards held at the end of the period (`to`, or
 * now if that is later than now): each card's last movement up to then
 * (`balance_after`). So last month's report shows last month's liability,
 * never today's. It is split into cards that could still be spent then and
 * cards already past their date: the latter are still owed until breakage
 * takes them off.
 */
export interface GiftCardFigure {
  count: number;
  amount: number;
}

export interface GiftCardBranchFlow {
  locationId: string | null;
  name: string | null;
  /** Issued and reloaded at the branch, less what its voids and returns took back. */
  sold: GiftCardFigure;
  /** Spent at the branch's tills, less what was given back. */
  spent: GiftCardFigure;
  /** sold − spent: below zero, cards sold elsewhere were spent here. */
  net: number;
}

export interface GiftCardOutstanding {
  cards: number;
  amount: number;
  expiredCards: number;
  expiredAmount: number;
}

export interface GiftCardCurrencyReport {
  currency: string;
  issued: { cards: number; amount: number; bySource: Record<GiftCardSource, GiftCardFigure> };
  reloaded: GiftCardFigure;
  /** Paid with cards at sales. */
  spent: GiftCardFigure;
  /** Put back on cards by a return or a void of the sale they paid. */
  givenBack: GiftCardFigure;
  /** Spent less given back. */
  redeemed: GiftCardFigure;
  voidedByHand: GiftCardFigure;
  /** Taken back with the sale or the return that sold or reloaded the card. */
  takenBack: GiftCardFigure;
  /** Both kinds of void. */
  voided: GiftCardFigure;
  /** Breakage (R7): what lapsed cards still held, taken off. */
  expired: GiftCardFigure;
  outstanding: GiftCardOutstanding;
  branches: GiftCardBranchFlow[];
}

export interface GiftCardReport extends GiftCardCurrencyReport {
  from: string | null;
  to: string;
  /** The business currency's block first, then any other currency's. */
  currencies: GiftCardCurrencyReport[];
}

/** The business currency first, then the others by code. */
function currencyOrder(main: string) {
  return (a: string, b: string) => (a === main ? -1 : b === main ? 1 : a.localeCompare(b));
}

export interface GiftCardHolding {
  currency: string;
  cards: number;
  amount: number;
}

/**
 * What the cards a customer could still spend hold right now: not voided,
 * not past their date, with money left, per currency. Settings shows it
 * before a save stops the till taking cards (R4), or moves the currency away
 * from the one live cards hold (R8). Read from the cards themselves, not the
 * ledger: only today matters here. The top-level figures are the business
 * currency's.
 */
export async function outstandingGiftCards(now: Date = new Date()): Promise<GiftCardHolding & { currencies: GiftCardHolding[] }> {
  const { currency } = await readGiftCardSettings();
  const { rows } = await getDb().execute<{ currency: string; cards: string; amount: string }>(sql`
    select currency, count(*) as cards, sum(balance) as amount
    from gift_cards
    where status <> 'void' and balance > 0 and (expires_at is null or expires_at > ${now})
    group by currency`);
  const currencies = rows
    .map((row) => ({ currency: row.currency, cards: Number(row.cards), amount: quantizeToCurrency(Number(row.amount), row.currency) }))
    .sort((a, b) => currencyOrder(currency)(a.currency, b.currency));
  const main = currencies.find((row) => row.currency === currency);
  return { currency, cards: main?.cards ?? 0, amount: main?.amount ?? 0, currencies };
}

type KindRow = { _id: { currency: string; kind: string; source: GiftCardSource | null; byHand: boolean | null }; count: number; amount: number };
type BranchRow = { _id: { currency: string; locationId: string | null }; soldCount: number; sold: number; spentCount: number; spent: number };
type HeldRow = { _id: { currency: string; state: "live" | "expired" }; cards: number; amount: number };

/** A period's rows: from its first instant (when it has one) to its last. */
const inPeriod = (from: Date | null, to: Date) => (from ? sql`at >= ${from} and at <= ${to}` : sql`at <= ${to}`);

export async function giftCardReport(params: { from?: Date | null; to?: Date | null; now?: Date } = {}): Promise<GiftCardReport> {
  const to = params.to ?? new Date();
  const from = params.from ?? null;
  const now = params.now ?? new Date();
  const { currency: mainCurrency } = await readGiftCardSettings();
  // The end of the period, or now for a period that has not ended yet.
  const asOf = to.getTime() < now.getTime() ? to : now;
  const db = getDb();
  const [kindRows, flowRows, heldRows] = await Promise.all([
    db.execute<{ currency: string; kind: string; source: GiftCardSource | null; by_hand: boolean | null; count: string; amount: string }>(sql`
      select currency, kind,
        -- A sale's issue row carries no source (R6).
        case when kind = 'issue' then coalesce(source, 'sale') end as source,
        case when kind = 'void' then key like 'manual-void:%' end as by_hand,
        count(*) as count, sum(amount) as amount
      from gift_card_transactions
      where ${inPeriod(from, to)}
      group by 1, 2, 3, 4`),
    // Rows a sale or a return wrote: a manual void and breakage have no sale, back-office and imported cards no branch.
    db.execute<{ currency: string; location_id: string | null; sold_count: string; sold: string; spent_count: string; spent: string }>(sql`
      select currency, location_id,
        count(*) filter (where kind in ('issue', 'reload')) as sold_count,
        coalesce(sum(case when kind in ('issue', 'reload') then amount when kind = 'void' then -amount else 0 end), 0) as sold,
        count(*) filter (where kind = 'redeem') as spent_count,
        coalesce(sum(case when kind = 'redeem' then amount when kind = 'refund' then -amount else 0 end), 0) as spent
      from gift_card_transactions
      where ${inPeriod(from, to)} and kind in ('issue', 'reload', 'void', 'redeem', 'refund') and sale_id is not null
      group by 1, 2`),
    // Each card's last movement up to then: what it held at the end of the period.
    db.execute<{ currency: string; state: "live" | "expired"; cards: string; amount: string }>(sql`
      with last as (
        select distinct on (gift_card_id) gift_card_id, balance_after, currency
        from gift_card_transactions
        where at <= ${asOf}
        order by gift_card_id, at desc, id desc
      )
      select last.currency,
        case when cards.expires_at is not null and cards.expires_at <= ${asOf} then 'expired' else 'live' end as state,
        count(*) as cards, sum(last.balance_after) as amount
      from last left join gift_cards cards on cards.id = last.gift_card_id
      where last.balance_after > 0
      group by 1, 2`),
  ]);
  const kinds: KindRow[] = kindRows.rows.map((row) => ({
    _id: { currency: row.currency, kind: row.kind, source: row.source ?? null, byHand: row.by_hand ?? null },
    count: Number(row.count),
    amount: Number(row.amount),
  }));
  const flows: BranchRow[] = flowRows.rows.map((row) => ({
    _id: { currency: row.currency, locationId: row.location_id ?? null },
    soldCount: Number(row.sold_count),
    sold: Number(row.sold),
    spentCount: Number(row.spent_count),
    spent: Number(row.spent),
  }));
  const held: HeldRow[] = heldRows.rows.map((row) => ({ _id: { currency: row.currency, state: row.state }, cards: Number(row.cards), amount: Number(row.amount) }));

  const names = await locationNames(flows.map((row) => row._id.locationId));

  const codes = new Set<string>([mainCurrency, ...kinds.map((row) => row._id.currency), ...held.map((row) => row._id.currency)]);
  const currencies = [...codes].filter(Boolean).sort(currencyOrder(mainCurrency)).map((currency): GiftCardCurrencyReport => {
    const money = (value: number) => quantizeToCurrency(value, currency);
    const sum = (match: (row: KindRow["_id"]) => boolean): GiftCardFigure => {
      const rows = kinds.filter((row) => row._id.currency === currency && match(row._id));
      return { count: rows.reduce((total, row) => total + row.count, 0), amount: money(rows.reduce((total, row) => total + row.amount, 0)) };
    };
    const of = (kind: string) => sum((row) => row.kind === kind);
    const issued = of("issue");
    const spent = of("redeem");
    const givenBack = of("refund");
    const voidedByHand = sum((row) => row.kind === "void" && row.byHand === true);
    const takenBack = sum((row) => row.kind === "void" && row.byHand !== true);
    const live = held.find((row) => row._id.currency === currency && row._id.state === "live");
    const lapsed = held.find((row) => row._id.currency === currency && row._id.state === "expired");
    const branches = flows
      .filter((row) => row._id.currency === currency)
      .map((row) => {
        const id = row._id.locationId;
        const sold = money(row.sold);
        const spentHere = money(row.spent);
        return {
          locationId: id,
          name: id ? (names.get(id) ?? null) : null,
          sold: { count: row.soldCount, amount: sold },
          spent: { count: row.spentCount, amount: spentHere },
          net: money(sold - spentHere),
        };
      })
      .sort((a, b) => (a.name ?? "￿").localeCompare(b.name ?? "￿"));
    return {
      currency,
      issued: {
        cards: issued.count,
        amount: issued.amount,
        bySource: Object.fromEntries(GIFT_CARD_SOURCES.map((source) => [source, sum((row) => row.kind === "issue" && row.source === source)])) as Record<GiftCardSource, GiftCardFigure>,
      },
      reloaded: of("reload"),
      spent,
      givenBack,
      redeemed: { count: spent.count, amount: money(spent.amount - givenBack.amount) },
      voidedByHand,
      takenBack,
      voided: { count: voidedByHand.count + takenBack.count, amount: money(voidedByHand.amount + takenBack.amount) },
      expired: of("expire"),
      outstanding: {
        cards: live?.cards ?? 0,
        amount: money(live?.amount ?? 0),
        expiredCards: lapsed?.cards ?? 0,
        expiredAmount: money(lapsed?.amount ?? 0),
      },
      branches,
    };
  });

  return {
    ...currencies[0]!,
    from: from ? from.toISOString() : null,
    to: to.toISOString(),
    currencies,
  };
}

/**
 * The tiles above /gift-cards (R9): what live cards hold now, what cards past
 * their date still hold (owed until breakage takes it off), and what was
 * issued and spent this business month, in the business currency. Any other
 * currency's live balance comes back in `otherCurrencies`, never added in.
 */
export interface GiftCardListSummary {
  currency: string;
  month: string;
  outstanding: { cards: number; amount: number };
  expiredHeld: { cards: number; amount: number };
  issuedThisMonth: { cards: number; amount: number };
  /** Spent at sales this month, less what returns and voids gave back. */
  spentThisMonth: { count: number; amount: number };
  otherCurrencies: GiftCardHolding[];
}

export async function giftCardListSummary(now: Date = new Date()): Promise<GiftCardListSummary> {
  const { currency, timeZone } = await readGiftCardSettings();
  const month = businessMonth(now, timeZone);
  const { from } = monthBounds(month, timeZone);
  const money = (value: number) => quantizeToCurrency(value, currency);
  const db = getDb();
  const [cardRows, movedRows] = await Promise.all([
    db.execute<{ currency: string; expired: boolean; cards: string; amount: string }>(sql`
      select currency, (expires_at is not null and expires_at <= ${now}) as expired, count(*) as cards, sum(balance) as amount
      from gift_cards
      where status <> 'void' and balance > 0
      group by 1, 2`),
    db.execute<{ kind: string; count: string; amount: string }>(sql`
      select kind, count(*) as count, sum(amount) as amount
      from gift_card_transactions
      where currency = ${currency} and kind in ('issue', 'redeem', 'refund') and at >= ${from} and at <= ${now}
      group by kind`),
  ]);
  const cards = cardRows.rows.map((row) => ({ _id: { currency: row.currency, expired: row.expired }, cards: Number(row.cards), amount: Number(row.amount) }));
  const moved = movedRows.rows.map((row) => ({ _id: row.kind, count: Number(row.count), amount: Number(row.amount) }));
  const held = (code: string, expired: boolean) => cards.find((row) => row._id.currency === code && row._id.expired === expired);
  const kind = (name: string) => moved.find((row) => row._id === name) ?? { count: 0, amount: 0 };
  const others = [...new Set(cards.map((row) => row._id.currency))].filter((code) => code !== currency).sort();
  return {
    currency,
    month,
    outstanding: { cards: held(currency, false)?.cards ?? 0, amount: money(held(currency, false)?.amount ?? 0) },
    expiredHeld: { cards: held(currency, true)?.cards ?? 0, amount: money(held(currency, true)?.amount ?? 0) },
    issuedThisMonth: { cards: kind("issue").count, amount: money(kind("issue").amount) },
    spentThisMonth: { count: kind("redeem").count, amount: money(kind("redeem").amount - kind("refund").amount) },
    otherCurrencies: others.map((code) => {
      const rows = cards.filter((row) => row._id.currency === code);
      return { currency: code, cards: rows.reduce((total, row) => total + row.cards, 0), amount: quantizeToCurrency(rows.reduce((total, row) => total + row.amount, 0), code) };
    }),
  };
}

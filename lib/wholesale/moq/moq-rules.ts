/**
 * BT W1 Wholesale (D-763; 00-shared-foundations.md `moq`, 04-wholesale.md "Customer MOQ"): a product's minimum order
 * quantity and pack for a customer, pure.
 *
 * - A rule is for everyone (no trade, no customer), one trade type, or one customer. The customer's own rule is over
 *   their trade's, which is over everyone's (`moqFor`).
 * - A document's quantity of a product is its lines' together, in base units (a pack line × its factor); returns
 *   (zero or less) are not ordered and are left out.
 * - Breach: under the minimum, or not a whole number of packs (`packQty`). One breach per product.
 */

export interface MoqRule {
  productId: string;
  tradeType: string | null;
  customerId: string | null;
  minQty: number;
  packQty: number | null;
}

export interface MoqLine {
  productId: string;
  /** Base units (the caller multiplies a pack line by its factor). */
  qty: number;
}

export interface MoqBreach {
  productId: string;
  qty: number;
  minQty: number;
  packQty: number | null;
  /** Which rule held: the customer's own, their trade's or everyone's. */
  scope: "customer" | "trade" | "everyone";
  kind: "below_min" | "not_pack";
}

const EPS = 1e-6;

/** The rule that holds for a customer (null: none). */
export function moqFor(rules: readonly MoqRule[], productId: string, buyer: { customerId: string | null; tradeType: string | null }): (MoqRule & { scope: MoqBreach["scope"] }) | null {
  const mine = rules.filter((rule) => rule.productId === productId);
  const own = buyer.customerId ? mine.find((rule) => rule.customerId === buyer.customerId) : undefined;
  if (own) return { ...own, scope: "customer" };
  const trade = buyer.tradeType ? mine.find((rule) => !rule.customerId && rule.tradeType === buyer.tradeType) : undefined;
  if (trade) return { ...trade, scope: "trade" };
  const everyone = mine.find((rule) => !rule.customerId && !rule.tradeType);
  return everyone ? { ...everyone, scope: "everyone" } : null;
}

/** Whether `qty` is a whole number of `pack`s (to six places, the quantity column's). */
export function wholePacks(qty: number, pack: number): boolean {
  if (!(pack > 0)) return true;
  const packs = qty / pack;
  return Math.abs(packs - Math.round(packs)) < EPS;
}

/** The document's lines against the rules: one breach per product that falls short. */
export function moqBreaches(lines: readonly MoqLine[], rules: readonly MoqRule[], buyer: { customerId: string | null; tradeType: string | null }): MoqBreach[] {
  const totals = new Map<string, number>();
  for (const line of lines) {
    const qty = Number(line.qty);
    if (!line.productId || !Number.isFinite(qty) || qty <= 0) continue;
    totals.set(line.productId, (totals.get(line.productId) ?? 0) + qty);
  }
  const out: MoqBreach[] = [];
  for (const [productId, qty] of totals) {
    const rule = moqFor(rules, productId, buyer);
    if (!rule) continue;
    const rounded = Math.round(qty * 1e6) / 1e6;
    if (rounded + EPS < rule.minQty) out.push({ productId, qty: rounded, minQty: rule.minQty, packQty: rule.packQty, scope: rule.scope, kind: "below_min" });
    else if (rule.packQty && !wholePacks(rounded, rule.packQty)) out.push({ productId, qty: rounded, minQty: rule.minQty, packQty: rule.packQty, scope: rule.scope, kind: "not_pack" });
  }
  return out;
}

/** One sentence for a refusal (names: product id → name). */
export function moqMessage(breaches: readonly MoqBreach[], names: ReadonlyMap<string, string> = new Map()): string {
  return breaches
    .map((breach) => {
      const name = names.get(breach.productId) ?? breach.productId;
      return breach.kind === "below_min" ? `${name}: ${breach.qty} is under the minimum order of ${breach.minQty}` : `${name}: ${breach.qty} is not a whole number of packs of ${breach.packQty}`;
    })
    .join("; ");
}

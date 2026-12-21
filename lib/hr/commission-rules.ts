import { addDays, monthDays } from "@/lib/dates/business-time";
import type { CommissionAppliesTo, CommissionPeriod, CommissionRuleKind, CommissionScope, WeekDay } from "@/lib/hr/hr-values";
import { weekStart } from "@/lib/hr/hr-time";

/**
 * Commission rules (docs/HRM_PLAN.md P28 b, §4.9): which percent a sale line
 * earns its salesperson, and which target bonus a week or a month earns.
 *
 * A line's percent comes from the rules that match it on the day of its sale,
 * and from the person's own rate that day (Team → Commission %, P28 a). The
 * most specific match wins: product > brand > category > everything, then
 * person > role > everyone. The person's own rate counts as theirs on
 * everything, so a brand rule for everyone beats it and a rule for everyone
 * on everything does not; a rule for the person on everything beats it. Two
 * rules of the same rank: the one that started later, then the larger id.
 *
 * A target bonus is earned per week (Settings → HR "Week starts on") or per
 * calendar month, by the net sales of the whole week or month (sales less
 * returns, each on its own day, as the reports count them), and it belongs to
 * the period its last day falls in, as a week's overtime does (§4.4).
 *
 * Pure and client-safe: the report, the pay run (W2-B) and the screens resolve
 * the same way.
 */

/** A commission rule as the calculation reads it. Days are "YYYY-MM-DD". */
export interface CommissionRuleFacts {
  id: string;
  kind: CommissionRuleKind;
  appliesTo: CommissionAppliesTo;
  roleId: string | null;
  userId: string | null;
  scope: CommissionScope;
  scopeId: string | null;
  rate: number | null;
  period: CommissionPeriod | null;
  threshold: number | null;
  bonusAmount: number | null;
  bonusRate: number | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  isActive: boolean;
}

/** The salesperson a rule is matched against: their login and roles, and their own targets (Team → Sales targets). */
export interface CommissionPerson {
  userId: string;
  roleIds: readonly string[];
  targets?: { weekly?: number | null; monthly?: number | null };
}

/** What a line is: its product, and the product's category and brand. */
export interface CommissionItem {
  productId: string | null;
  categoryId: string | null;
  brandId: string | null;
}

export const SCOPE_RANK: Record<CommissionScope, number> = { product: 3, brand: 2, category: 1, all: 0 };
export const APPLIES_RANK: Record<CommissionAppliesTo, number> = { person: 2, role: 1, everyone: 0 };

/** Whether a rule is in force on `day`. */
export function ruleInForce(rule: Pick<CommissionRuleFacts, "isActive" | "effectiveFrom" | "effectiveTo">, day: string): boolean {
  return rule.isActive && rule.effectiveFrom <= day && (rule.effectiveTo === null || day <= rule.effectiveTo);
}

/** Whether a rule is for this person: everyone, one of their roles, or them. */
export function ruleForPerson(rule: Pick<CommissionRuleFacts, "appliesTo" | "roleId" | "userId">, person: CommissionPerson): boolean {
  if (rule.appliesTo === "everyone") return true;
  if (rule.appliesTo === "role") return rule.roleId !== null && person.roleIds.includes(rule.roleId);
  return rule.userId === person.userId;
}

/** Whether a rule covers this item: everything, or its product, brand or category. */
export function ruleCoversItem(rule: Pick<CommissionRuleFacts, "scope" | "scopeId">, item: CommissionItem): boolean {
  switch (rule.scope) {
    case "all":
      return true;
    case "product":
      return rule.scopeId !== null && rule.scopeId === item.productId;
    case "brand":
      return rule.scopeId !== null && rule.scopeId === item.brandId;
    case "category":
      return rule.scopeId !== null && rule.scopeId === item.categoryId;
  }
}

/** Where a line's percent came from: a rule, the person's own rate, or nothing (0). */
export type RateSource = { kind: "rule"; ruleId: string } | { kind: "personal" } | { kind: "none" };

export interface ResolvedRate {
  rate: number;
  source: RateSource;
}

/** [scope, applies to, a rule over the own rate, start day, id]: the larger wins. */
type Rank = [number, number, number, string, string];

function outranks(a: Rank, b: Rank): boolean {
  for (let index = 0; index < a.length; index += 1) {
    if (a[index]! > b[index]!) return true;
    if (a[index]! < b[index]!) return false;
  }
  return false;
}

/**
 * The percent a line sold on `day` earns `person`: the most specific rate rule
 * in force that day for them and the item, or their own rate that day
 * (`personalRate`, null for none). 0 when nothing applies.
 */
export function resolveLineRate(input: {
  item: CommissionItem;
  person: CommissionPerson;
  day: string;
  rules: readonly CommissionRuleFacts[];
  personalRate: number | null;
}): ResolvedRate {
  let best: { rank: Rank; resolved: ResolvedRate } | null =
    input.personalRate === null
      ? null
      : { rank: [SCOPE_RANK.all, APPLIES_RANK.person, 0, "", ""], resolved: { rate: input.personalRate, source: { kind: "personal" } } };
  for (const rule of input.rules) {
    if (rule.kind !== "rate" || rule.rate === null) continue;
    if (!ruleInForce(rule, input.day) || !ruleForPerson(rule, input.person) || !ruleCoversItem(rule, input.item)) continue;
    const rank: Rank = [SCOPE_RANK[rule.scope], APPLIES_RANK[rule.appliesTo], 1, rule.effectiveFrom, rule.id];
    if (!best || outranks(rank, best.rank)) best = { rank, resolved: { rate: rule.rate, source: { kind: "rule", ruleId: rule.id } } };
  }
  return best?.resolved ?? { rate: 0, source: { kind: "none" } };
}

/** A week or a calendar month a target bonus is counted over. */
export interface BonusWindow {
  period: CommissionPeriod;
  from: string;
  to: string;
}

/**
 * The weeks and months whose last day falls between `from` and `to` (both
 * included): the bonus windows a report or a pay run of those days counts,
 * each whole, so a bonus is counted once whichever periods are asked for.
 */
export function bonusWindowsEndingIn(from: string, to: string, weekStartsOn: WeekDay): BonusWindow[] {
  if (to < from) return [];
  const windows: BonusWindow[] = [];
  // The first week ending on or after `from`: the one `from` is in.
  for (let first = weekStart(from, weekStartsOn); ; first = addDays(first, 7)) {
    const last = addDays(first, 6);
    if (last > to) break;
    if (last >= from) windows.push({ period: "week", from: first, to: last });
  }
  for (let month = from.slice(0, 7); ; ) {
    const { first, last } = monthDays(month);
    if (first > to) break;
    if (last >= from && last <= to) windows.push({ period: "month", from: first, to: last });
    const [y, m] = month.split("-").map(Number);
    month = m === 12 ? `${y! + 1}-01` : `${y}-${String(m! + 1).padStart(2, "0")}`;
  }
  return windows;
}

/**
 * The target bonus rule that counts for `person` over a window: the most
 * specific one of that period in force on the window's last day. One per
 * week and one per month at most.
 */
export function resolveBonusRule(person: CommissionPerson, window: BonusWindow, rules: readonly CommissionRuleFacts[]): CommissionRuleFacts | null {
  let best: { rank: Rank; rule: CommissionRuleFacts } | null = null;
  for (const rule of rules) {
    if (rule.kind !== "target_bonus" || rule.period !== window.period) continue;
    if (!ruleInForce(rule, window.to) || !ruleForPerson(rule, person)) continue;
    const rank: Rank = [SCOPE_RANK[rule.scope], APPLIES_RANK[rule.appliesTo], 1, rule.effectiveFrom, rule.id];
    if (!best || outranks(rank, best.rank)) best = { rank, rule };
  }
  return best?.rule ?? null;
}

/** The target a bonus rule asks for: its own, else the person's own weekly or monthly target; null for none. */
export function bonusThreshold(rule: Pick<CommissionRuleFacts, "threshold" | "period">, person: CommissionPerson): number | null {
  if (rule.threshold !== null) return rule.threshold;
  const own = rule.period === "week" ? person.targets?.weekly : person.targets?.monthly;
  return typeof own === "number" && own > 0 ? own : null;
}

/**
 * The bonus a window's net sales (within the rule's scope) earn: the fixed
 * amount plus the percent of those sales, when they reach the target. 0
 * below it, with no target, or with no sales. Unrounded.
 */
export function bonusFor(rule: CommissionRuleFacts, person: CommissionPerson, net: number): number {
  const threshold = bonusThreshold(rule, person);
  if (threshold === null || net <= 0 || net < threshold) return 0;
  return (rule.bonusAmount ?? 0) + (rule.bonusRate ? (net * rule.bonusRate) / 100 : 0);
}

/** One rate of a person's history: from a day on, a percent or none. */
export interface RateEntry {
  effectiveFrom: string;
  rate: number | null;
}

/**
 * A person's own rate on `day` from their history (P28 a): the entry with the
 * latest start on or before it; null before the first entry and for a "none".
 * `history` in any order.
 */
export function rateOn(history: readonly RateEntry[], day: string): number | null {
  let found: RateEntry | null = null;
  for (const entry of history) {
    if (entry.effectiveFrom <= day && (found === null || entry.effectiveFrom > found.effectiveFrom)) found = entry;
  }
  return found?.rate ?? null;
}

/**
 * How a person's own rate reads over a period: "2%", "2% → 3%" when it
 * changed in it, "" for none throughout. Plain digits, as every report prints
 * numbers.
 */
export function rateTrail(history: readonly RateEntry[], from: string, to: string): Array<number | null> {
  const trail: Array<number | null> = [rateOn(history, from)];
  const changes = history.filter((entry) => entry.effectiveFrom > from && entry.effectiveFrom <= to).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  for (const entry of changes) if (entry.rate !== trail[trail.length - 1]) trail.push(entry.rate);
  return trail;
}

/** A trail as words: "2% → 3%", "— → 3%" for none to a rate. */
export function rateTrailText(trail: readonly (number | null)[]): string {
  return trail.map((rate) => (rate === null ? "—" : `${Number(rate.toFixed(2))}%`)).join(" → ");
}

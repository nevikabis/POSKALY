import { APPLIES_RANK, SCOPE_RANK, ruleCoversItem, ruleForPerson, ruleInForce, resolveLineRate, type CommissionItem, type CommissionPerson, type CommissionRuleFacts, type ResolvedRate } from "./commission-rules";

/**
 * CG3 W3-T3 (G8.1 "provider revenue and commission"; design/SV.md SV13 "People"): the commission rule kind `service`.
 *
 * A `service` rule pays the person who did a service, per service line sold through an appointment: a percent of the
 * line (`rate`) or a fixed amount per service (`bonusAmount`; a rule with both pays the percent). It matches like a `rate`
 * rule (person > role > everyone, product > brand > category > all, the later start wins a tie) and beats a plain `rate`
 * rule for the same line: a shop that pays its stylists 40% of a haircut says so with a service rule on the product.
 *
 * The kind `service` is added to COMMISSION_RULE_KINDS, the table's CHECK and the commission form's schema by the W2-J/W3-J
 * join (join note W3-T3, "Commission rule kind"); a rule of any other kind is ignored here, as `resolveLineRate` ignores
 * a `service` one (it reads `kind === "rate"` only). Pure and client-safe: the report, the pay run and the screens resolve
 * the same way.
 */

export const SERVICE_COMMISSION_KIND = "service";

/** A commission rule as the service resolver reads it: the plain facts, the kind a string (the union gains `service` at the join). */
export type ServiceCommissionRuleFacts = Omit<CommissionRuleFacts, "kind"> & { kind: string };

export type ServiceCommissionSource = { kind: "service_rule"; ruleId: string } | ResolvedRate["source"];

export interface ServiceCommission {
  /** The amount the person earns on the line, in the line's currency (rounded to 2 places). */
  amount: number;
  /** The percent behind it (0 for a fixed amount). */
  rate: number;
  source: ServiceCommissionSource;
}

type Rank = [number, number, string, string];

const better = (a: Rank, b: Rank): boolean => {
  for (let index = 0; index < a.length; index += 1) {
    if (a[index]! > b[index]!) return true;
    if (a[index]! < b[index]!) return false;
  }
  return false;
};

const cents = (value: number) => Math.round(value * 100) / 100;

/**
 * What a person earns on one service line sold on `day`: the best `service` rule in force for them and the item, else the
 * person's usual rate for the item (`resolveLineRate`, with `rules` and `personalRate`), else nothing.
 */
export function resolveServiceCommission(input: {
  item: CommissionItem;
  person: CommissionPerson;
  day: string;
  /** The line's net amount (the commission's base). */
  lineAmount: number;
  rules: readonly ServiceCommissionRuleFacts[];
  personalRate: number | null;
}): ServiceCommission {
  let best: { rank: Rank; rule: ServiceCommissionRuleFacts } | null = null;
  for (const rule of input.rules) {
    if (rule.kind !== SERVICE_COMMISSION_KIND || (rule.rate === null && rule.bonusAmount === null)) continue;
    if (!ruleInForce(rule, input.day) || !ruleForPerson(rule, input.person) || !ruleCoversItem(rule, input.item)) continue;
    const rank: Rank = [SCOPE_RANK[rule.scope] * 10 + APPLIES_RANK[rule.appliesTo], 0, rule.effectiveFrom, rule.id];
    if (!best || better(rank, best.rank)) best = { rank, rule };
  }
  if (best) {
    const { rule } = best;
    if (rule.rate !== null) return { amount: cents((input.lineAmount * rule.rate) / 100), rate: rule.rate, source: { kind: "service_rule", ruleId: rule.id } };
    return { amount: cents(rule.bonusAmount ?? 0), rate: 0, source: { kind: "service_rule", ruleId: rule.id } };
  }
  const usual = resolveLineRate({ item: input.item, person: input.person, day: input.day, rules: input.rules as readonly CommissionRuleFacts[], personalRate: input.personalRate });
  return { amount: cents((input.lineAmount * usual.rate) / 100), rate: usual.rate, source: usual.source };
}

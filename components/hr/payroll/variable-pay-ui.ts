import type { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { VariablePayBasis } from "@/lib/hr/hr-values";
import type { VariablePayTypeView } from "@/lib/hr/variable-pay";

/** The words HR → Payroll → Variable pay shares (docs/HRM2_PLAN.md §4.6). */

export const BASIS_FALLBACK: Record<VariablePayBasis, string> = {
  per_day_present: "A day present",
  per_shift_label: "A shift with a label",
  per_hour: "An hour worked",
  manual: "Given by hand",
};

export type Translate = ReturnType<typeof useFallbackTranslator>;

/** "60 a day present", "200 a Night shift", "Given by hand". */
export function typeRule(type: Pick<VariablePayTypeView, "basis" | "rate" | "shiftLabel">, tSafe: Translate, money: (value: number) => string): string {
  if (type.basis === "manual") {
    return type.rate !== null ? tSafe("hr.variablePay.rule.manualRate", "Given by hand, {rate} each", { rate: money(type.rate) }) : tSafe("hr.variablePay.basis.manual", BASIS_FALLBACK.manual);
  }
  const rate = money(type.rate ?? 0);
  if (type.basis === "per_day_present") return tSafe("hr.variablePay.rule.perDay", "{rate} a day present", { rate });
  if (type.basis === "per_hour") return tSafe("hr.variablePay.rule.perHour", "{rate} an hour worked", { rate });
  return tSafe("hr.variablePay.rule.perShift", "{rate} a \"{label}\" shift worked", { rate, label: type.shiftLabel ?? "" });
}

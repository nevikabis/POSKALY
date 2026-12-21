import type { SegmentRange, SegmentRules } from "@/lib/marketing/segment-rules";
import type { ConsentState } from "@/lib/marketing/marketing-values";

/**
 * A segment's rules in a few short phrases, for the list ("Gold, Platinum",
 * "Last bought more than 60 days ago"). Pure: the caller hands in the
 * translator, the names of ids and the money and month formats.
 */

export interface SegmentOptions {
  loyaltyEnabled: boolean;
  /** Tier names, lowest first. */
  tiers: string[];
  groups: { id: string; name: string }[];
  tags: string[];
  branches: { id: string; name: string }[];
  /** Null: every branch; otherwise the ones "bought at" may name (P20). */
  myBranchIds: string[] | null;
  /** Locale codes the business is served in. */
  languages: string[];
}

export type Translate = (key: string, fallback: string, values?: Record<string, string | number>) => string;

export interface SummaryFormat {
  money: (value: number) => string;
  month: (month: number) => string;
  language: (code: string) => string;
}

// i18n-prefix: marketing.segments.consent.
export function consentLabel(t: Translate, state: ConsentState): string {
  const fallback: Record<ConsentState, string> = {
    not_asked: "Not asked",
    subscribed: "Agreed",
    unsubscribed: "Said no",
    invalid: "Wrong number or address",
  };
  return t(`marketing.segments.consent.${state}`, fallback[state]);
}

function names(ids: string[], list: { id: string; name: string }[]): string {
  return ids.map((id) => list.find((entry) => entry.id === id)?.name ?? "?").join(", ");
}

function rangeText(t: Translate, range: SegmentRange, show: (value: number) => string): string {
  if (range.min !== undefined && range.max !== undefined) {
    return t("marketing.segments.summary.between", "{min}–{max}", { min: show(range.min), max: show(range.max) });
  }
  if (range.min !== undefined) return t("marketing.segments.summary.atLeast", "at least {value}", { value: show(range.min) });
  return t("marketing.segments.summary.atMost", "at most {value}", { value: show(range.max ?? 0) });
}

export function describeRules(rules: SegmentRules, t: Translate, options: SegmentOptions, format: SummaryFormat): string[] {
  const out: string[] = [];
  if (rules.tiers) out.push(t("marketing.segments.summary.tiers", "Tier: {value}", { value: rules.tiers.join(", ") }));
  if (rules.groupIds) out.push(t("marketing.segments.summary.groups", "Group: {value}", { value: names(rules.groupIds, options.groups) }));
  if (rules.tags) out.push(t("marketing.segments.summary.tags", "Tag: {value}", { value: rules.tags.join(", ") }));
  if (rules.createdLocationIds) {
    out.push(t("marketing.segments.summary.createdAt", "Added at: {value}", { value: names(rules.createdLocationIds, options.branches) }));
  }
  if (rules.boughtAtLocationIds) {
    out.push(t("marketing.segments.summary.boughtAt", "Bought at: {value}", { value: names(rules.boughtAtLocationIds, options.branches) }));
  }
  if (rules.spent) out.push(t("marketing.segments.summary.spent", "Spent {value}", { value: rangeText(t, rules.spent, format.money) }));
  if (rules.purchases) {
    out.push(t("marketing.segments.summary.purchases", "Bought {value} times", { value: rangeText(t, rules.purchases, String) }));
  }
  if (rules.lastPurchase) {
    out.push(
      rules.lastPurchase.when === "more_than"
        ? t("marketing.segments.summary.lastMoreThan", "Last bought more than {days} days ago", { days: rules.lastPurchase.days })
        : t("marketing.segments.summary.lastWithin", "Bought in the last {days} days", { days: rules.lastPurchase.days }),
    );
  }
  if (rules.firstPurchaseWithinDays !== undefined) {
    out.push(t("marketing.segments.summary.firstWithin", "First bought in the last {days} days", { days: rules.firstPurchaseWithinDays }));
  }
  if (rules.birthdayMonths) {
    out.push(t("marketing.segments.summary.birthday", "Birthday in: {value}", { value: rules.birthdayMonths.map(format.month).join(", ") }));
  }
  if (rules.hasDue !== undefined) {
    out.push(rules.hasDue ? t("marketing.segments.summary.owes", "Owes money") : t("marketing.segments.summary.owesNothing", "Owes nothing"));
  }
  if (rules.hasStoreCredit !== undefined) {
    out.push(
      rules.hasStoreCredit
        ? t("marketing.segments.summary.hasCredit", "Has store credit")
        : t("marketing.segments.summary.noCredit", "No store credit"),
    );
  }
  if (rules.minPoints !== undefined) out.push(t("marketing.segments.summary.points", "At least {value} points", { value: rules.minPoints }));
  if (rules.smsConsent) {
    out.push(t("marketing.segments.summary.sms", "SMS: {value}", { value: rules.smsConsent.map((state) => consentLabel(t, state)).join(", ") }));
  }
  if (rules.emailConsent) {
    out.push(
      t("marketing.segments.summary.email", "Email: {value}", { value: rules.emailConsent.map((state) => consentLabel(t, state)).join(", ") }),
    );
  }
  if (rules.languages) {
    out.push(t("marketing.segments.summary.languages", "Language: {value}", { value: rules.languages.map(format.language).join(", ") }));
  }
  return out;
}

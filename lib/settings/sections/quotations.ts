import { isRecord } from "@/lib/utils";
import { addProblem, has, readBoolean, readInteger, readText, requireBoolean, requireInteger, type SectionProblems } from "./shared";

/**
 * Settings → Quotations (docs/QUOTATION_PLAN.md P15, P1): the one switch for
 * quotations, off for a new business as gift cards' (gift-cards.ts). Off, the
 * menu leaves Sales → Quotations out (lib/navigation/nav-features.ts), the
 * till hides its button and every quotation route answers 404
 * (lib/sales/quotations/quotation-switch.ts). Quotations already made are
 * kept for when it is on again.
 *
 * Under it: how many days a new quotation runs for, the terms printed on it
 * (each quotation may change its own), and which prices a sale made from one
 * takes while it is still valid: the quoted ones (`quoted`, P1) or today's.
 * Past its last day a quotation always sells at today's prices.
 *
 * Client-safe: the settings tab, the menu and the server read the same shape;
 * every reader falls back to the default on a bad value.
 */

export const QUOTATION_CONVERT_PRICES = ["quoted", "today"] as const;
export type QuotationConvertPrice = (typeof QUOTATION_CONVERT_PRICES)[number];

export interface QuotationSettings {
  /** Quotations at all: off hides them everywhere. */
  enabled: boolean;
  /** Days a new quotation is valid for, from the day it is issued. */
  validityDays: number;
  /** The terms a new quotation starts with; may be empty. */
  terms: string;
  /** P1: a valid quotation sells at its own prices, or at today's. */
  convertPrice: QuotationConvertPrice;
}

export const QUOTATION_BOUNDS = {
  validityDays: { min: 1, max: 365 },
  terms: 4000,
} as const;

export const DEFAULT_QUOTATION_SETTINGS: QuotationSettings = {
  enabled: false,
  validityDays: 15,
  terms: "",
  convertPrice: "quoted",
};

function isConvertPrice(value: unknown): value is QuotationConvertPrice {
  return typeof value === "string" && (QUOTATION_CONVERT_PRICES as readonly string[]).includes(value);
}

export function normalizeQuotationSettings(raw: unknown): QuotationSettings {
  const stored = isRecord(raw) ? raw : {};
  const d = DEFAULT_QUOTATION_SETTINGS;
  return {
    enabled: readBoolean(stored.enabled, d.enabled),
    validityDays: readInteger(stored.validityDays, { ...QUOTATION_BOUNDS.validityDays, default: d.validityDays }),
    terms: readText(stored.terms, QUOTATION_BOUNDS.terms),
    convertPrice: isConvertPrice(stored.convertPrice) ? stored.convertPrice : d.convertPrice,
  };
}

/** Whether quotations are switched on (Settings → Quotations → Quotations). */
export function quotationsSwitchedOn(quotations: unknown): boolean {
  return normalizeQuotationSettings(quotations).enabled;
}

/** Validates a Settings → Quotations save in place (the terms trimmed). */
export function quotationProblems(data: Record<string, unknown>): SectionProblems {
  const problems: SectionProblems = {};
  requireBoolean(data, "enabled", problems, "quotations.enabled");
  requireInteger(data, "validityDays", QUOTATION_BOUNDS.validityDays, problems, "quotations.validityDays");
  if (has(data, "terms")) {
    if (typeof data.terms !== "string") addProblem(problems, "quotations.terms", "The terms must be text");
    else if (data.terms.trim().length > QUOTATION_BOUNDS.terms) {
      addProblem(problems, "quotations.terms", `The terms are at most ${QUOTATION_BOUNDS.terms} characters`);
    } else data.terms = data.terms.trim();
  }
  if (has(data, "convertPrice") && !isConvertPrice(data.convertPrice)) {
    addProblem(problems, "quotations.convertPrice", "Choose the quoted prices or today's");
  }
  return problems;
}

import { escapeHtml } from "@/lib/exports/report-html";
import type { LetterKind } from "@/lib/hr/hr-values";

/**
 * The rules of HR letters (docs/HRM2_PLAN.md §4.12, Q22), pure: the blanks a
 * template may hold (`{{employee.name}}`), which of them are pay, filling a
 * template in, the printable page a letter is, and the five sample templates
 * posify ships, switched off. The service (lib/hr/letters.ts) reads the
 * values; the template editor shows the same list. Client-safe.
 */

export const LETTER_NAME_MAX = 120;
export const LETTER_TITLE_MAX = 200;
/** A template's wording, and a letter's once filled in: a few pages at most. */
export const LETTER_BODY_MAX = 20_000;

/** Every blank a template may use, in the order the editor lists them. */
export const LETTER_PLACEHOLDERS = [
  "business.name",
  "business.address",
  "today",
  "employee.name",
  "employee.code",
  "employee.jobTitle",
  "employee.department",
  "employee.hireDate",
  "employee.endDate",
  "employee.confirmedOn",
  "pay.basic",
  "pay.gross",
  "payChange.from",
  "payChange.to",
  "payChange.effectiveFrom",
] as const;
export type LetterPlaceholder = (typeof LETTER_PLACEHOLDERS)[number];

/**
 * The blanks that print pay: a template holding one `needs_pay`, and only
 * someone who may see pay (`hr.view_pay`) issues it. A pay change's amounts
 * are pay as much as the rate is.
 */
export const PAY_PLACEHOLDERS: readonly LetterPlaceholder[] = ["pay.basic", "pay.gross", "payChange.from", "payChange.to", "payChange.effectiveFrom"];

/** The groups the editor shows the blanks in. */
export const PLACEHOLDER_GROUPS = {
  business: ["business.name", "business.address", "today"],
  employee: ["employee.name", "employee.code", "employee.jobTitle", "employee.department", "employee.hireDate", "employee.endDate", "employee.confirmedOn"],
  pay: ["pay.basic", "pay.gross", "payChange.from", "payChange.to", "payChange.effectiveFrom"],
} as const satisfies Record<string, readonly LetterPlaceholder[]>;

/** Any `{{ … }}`, known or not. */
const TOKEN = /\{\{\s*([^{}]*?)\s*\}\}/g;

export function isLetterPlaceholder(value: string): value is LetterPlaceholder {
  return (LETTER_PLACEHOLDERS as readonly string[]).includes(value);
}

/** The blanks a text names, each once, in the order they first appear. */
export function placeholdersIn(body: string): string[] {
  const seen = new Set<string>();
  for (const match of body.matchAll(TOKEN)) seen.add(match[1]!);
  return [...seen];
}

/** The `{{ … }}` a template names that posify does not know: a template keeping one is refused. */
export function unknownPlaceholders(body: string): string[] {
  return placeholdersIn(body).filter((name) => !isLetterPlaceholder(name));
}

/** Whether a template prints pay, so issuing it needs `hr.view_pay`. */
export function templateNeedsPay(body: string): boolean {
  return placeholdersIn(body).some((name) => (PAY_PLACEHOLDERS as readonly string[]).includes(name));
}

/** The values a letter is filled with, already worded (dates and money in the business's way); missing ones print blank. */
export type LetterValues = Partial<Record<LetterPlaceholder, string | null>>;

/**
 * A template filled in. A known blank takes its value (blank when there is
 * none: no end date yet, no pay change); an unknown one is left as written,
 * so nobody signs a letter with a blank hole they did not see.
 */
export function fillLetter(body: string, values: LetterValues): string {
  return body.replace(TOKEN, (token, name: string) => (isLetterPlaceholder(name) ? (values[name] ?? "") : token));
}

/** What the page of a letter carries besides its words. */
export interface LetterPage {
  business: string;
  address: string;
  number: string;
  title: string;
  body: string;
  locale: string;
  direction: "ltr" | "rtl";
}

/**
 * A letter as one printable page: the business at the top, the number, the
 * title, then the words, paragraph by paragraph (a blank line between two),
 * every value escaped. The same page goes to Chromium for the PDF and, where
 * the server has none, to the browser's print frame.
 */
export function letterHtml(page: LetterPage): string {
  const paragraphs = page.body
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
  const address = page.address ? `<div class="address">${escapeHtml(page.address).replace(/\n/g, "<br>")}</div>` : "";
  return `<!doctype html>
<html lang="${escapeHtml(page.locale)}" dir="${page.direction}">
<head>
<meta charset="utf-8">
<title>${escapeHtml(`${page.title} ${page.number}`)}</title>
<style>
@page { size: A4; margin: 22mm 20mm; }
* { box-sizing: border-box; }
body { margin: 0; color: #1f2933; font: 11pt/1.6 system-ui, "Segoe UI", "Noto Sans", "Noto Sans Bengali", "Nirmala UI", sans-serif; }
header { border-bottom: 1px solid #cbd2d9; padding-bottom: 10px; margin-bottom: 24px; }
.business { font-size: 15pt; font-weight: 600; }
.address { color: #52606d; font-size: 9.5pt; }
.number { color: #52606d; font-size: 9pt; margin-bottom: 16px; }
h1 { font-size: 13pt; margin: 0 0 18px; }
p { margin: 0 0 12px; white-space: normal; }
</style>
</head>
<body>
<header><div class="business">${escapeHtml(page.business)}</div>${address}</header>
<div class="number">${escapeHtml(page.number)}</div>
<h1>${escapeHtml(page.title)}</h1>
${paragraphs}
</body>
</html>`;
}

/** A sample template posify ships (§4.12): in English, switched off until the owner reads and changes it. */
export interface SampleLetterTemplate {
  /** Fixed, so the samples are made once whoever asks first. */
  id: string;
  name: string;
  kind: LetterKind;
  body: string;
}

const SIGN_OFF = "Yours sincerely,\n\n\n______________________\nFor {{business.name}}";

export const SAMPLE_LETTER_TEMPLATES: readonly SampleLetterTemplate[] = [
  {
    id: "00000000000000000000e701",
    name: "Appointment letter",
    kind: "appointment",
    body: `{{today}}

Dear {{employee.name}},

We are pleased to appoint you as {{employee.jobTitle}} in {{employee.department}} at {{business.name}}, from {{employee.hireDate}}. Your employee number is {{employee.code}}.

Your duties, working hours and other terms are as discussed with you and as set out in the rules of the business. Please sign and return a copy of this letter to accept it.

We look forward to working with you.

${SIGN_OFF}`,
  },
  {
    id: "00000000000000000000e702",
    name: "Confirmation letter",
    kind: "confirmation",
    body: `{{today}}

Dear {{employee.name}},

We are pleased to tell you that you have completed your probation, and your employment as {{employee.jobTitle}} is confirmed from {{employee.confirmedOn}}.

Thank you for your work so far. We wish you every success with us.

${SIGN_OFF}`,
  },
  {
    id: "00000000000000000000e703",
    name: "Increment letter",
    kind: "increment",
    body: `{{today}}

Dear {{employee.name}},

In recognition of your work, your pay is changed from {{payChange.from}} to {{payChange.to}}, from {{payChange.effectiveFrom}}.

All other terms of your employment stay as they are.

${SIGN_OFF}`,
  },
  {
    id: "00000000000000000000e704",
    name: "Experience certificate",
    kind: "experience",
    body: `{{today}}

To whom it may concern

This is to certify that {{employee.name}} (employee number {{employee.code}}) worked at {{business.name}} as {{employee.jobTitle}} from {{employee.hireDate}} to {{employee.endDate}}.

During this time we found them sincere and hard-working. We wish them well.

${SIGN_OFF}`,
  },
  {
    id: "00000000000000000000e705",
    name: "Salary certificate",
    kind: "salary",
    body: `{{today}}

To whom it may concern

This is to certify that {{employee.name}} (employee number {{employee.code}}) has worked at {{business.name}} as {{employee.jobTitle}} since {{employee.hireDate}}.

Their basic pay is {{pay.basic}} and their gross pay is {{pay.gross}} a month.

This certificate is given at their request.

${SIGN_OFF}`,
  },
];

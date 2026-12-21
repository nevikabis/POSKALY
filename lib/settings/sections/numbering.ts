import { isRecord } from "@/lib/utils";
import { addProblem, has, type SectionProblems } from "./shared";

/**
 * Settings → Numbering: the prefix and the zero-padding of every numbered
 * document. Client-safe (the tab previews with it); the server takes the next
 * number through `nextDocumentNumberFor` (lib/settings/document-numbers.ts).
 *
 * One counter per `<kind>:<prefix>` (lib/numbering.ts), so changing a prefix
 * starts the new one where the stored numbers under it end, and the old
 * numbers keep theirs. Padding is the minimum width: a sequence that outgrows
 * it simply gets longer, it never wraps.
 *
 * `receipt` is a customer receipt (money taken against a due, G2), not the
 * till slip: a POS sale is a `sale`, numbered with its register's receipt
 * prefix when the register has one.
 */
export const NUMBERED_DOCUMENTS = [
  "sale",
  "return",
  "receipt",
  "po",
  "grn",
  "bill",
  "payment",
  "journal",
  "transfer",
  "adjustment",
  "count",
  "giftCard",
  // P1 (owner, 2026-10-11): a purchase return is numbered as a debit note.
  "purchaseReturn",
  // G2: expenses, money moved between the business's accounts, opening balances,
  // customers' and suppliers' dues carried over from the old system.
  "expense",
  "fundTransfer",
  "openingBalance",
  "openingDue",
  // docs/QUOTATION_PLAN.md §4.2: a quotation, before a sale.
  "quotation",
  // BT port wave 4 (posmic CG-44): a warranty claim.
  "warrantyClaim",
  // HRM (docs/HRM_PLAN.md P3): an HR file, a pay run, an advance given to an employee, and the
  // payroll deductions paid on. A pay run is PAYRUN-, not PAY-: supplier payments already print PAY-.
  "employee",
  "payRun",
  "employeeAdvance",
  "payrollLiabilityPayment",
  // HRM2 (docs/HRM2_PLAN.md §4.1): a letter issued and an expense claim. A bonus run is a payRun.
  "letter",
  "expenseClaim",
  // BT port wave 2 (posmic CG3 W3-T9): a sales order and its delivery (DLV-, not DN-: DN- is the purchase return's debit note).
  "salesOrder",
  "delivery",
] as const;

export type NumberedDocument = (typeof NUMBERED_DOCUMENTS)[number];

export const DEFAULT_NUMBER_PREFIX: Record<NumberedDocument, string> = {
  sale: "SAL-",
  return: "RET-",
  receipt: "RCT-",
  po: "PO-",
  grn: "GRN-",
  bill: "BILL-",
  payment: "PAY-",
  journal: "JV-",
  transfer: "TRF-",
  adjustment: "ADJ-",
  count: "CNT-",
  giftCard: "GC-",
  purchaseReturn: "DN-",
  expense: "EXP-",
  fundTransfer: "FT-",
  openingBalance: "OB-",
  openingDue: "OD-",
  quotation: "QT-",
  warrantyClaim: "WC-",
  employee: "EMP-",
  payRun: "PAYRUN-",
  employeeAdvance: "ADV-",
  payrollLiabilityPayment: "PLP-",
  letter: "LTR-",
  expenseClaim: "CLM-",
  salesOrder: "SO-",
  delivery: "DLV-",
};

/** HRM: the kinds Settings → Numbering lists only while HR is switched on. */
export const HR_NUMBERED_DOCUMENTS: readonly NumberedDocument[] = ["employee", "payRun", "employeeAdvance", "payrollLiabilityPayment"];

/** HRM2: the kinds listed only while their own feature is on, which needs HR on as well (lib/hr/hr-features.ts). */
export const HR_FEATURE_NUMBERED_DOCUMENTS: Partial<Record<NumberedDocument, "letters" | "claims">> = { letter: "letters", expenseClaim: "claims" };

/** The width lib/numbering.ts pads to when nothing else is said. */
export const NUMBER_PADDING = { min: 3, max: 10, default: 6 } as const;
export const MAX_NUMBER_PREFIX_LENGTH = 10;
const PREFIX_PATTERN = /^[A-Z0-9-]{1,10}$/;

export interface DocumentNumbering {
  prefix: string;
  padding: number;
}

export type NumberingSettings = Record<NumberedDocument, DocumentNumbering>;

/**
 * What one document kind is numbered with, from the stored section: a
 * missing or malformed prefix reads as the default, a padding outside the
 * bounds as the default width.
 */
export function documentNumbering(
  numbering: unknown,
  kind: NumberedDocument,
): DocumentNumbering {
  const stored = isRecord(numbering) && isRecord(numbering[kind]) ? numbering[kind] : {};
  const prefix =
    typeof stored.prefix === "string" && PREFIX_PATTERN.test(stored.prefix)
      ? stored.prefix
      : DEFAULT_NUMBER_PREFIX[kind];
  const padding =
    typeof stored.padding === "number" &&
    Number.isInteger(stored.padding) &&
    stored.padding >= NUMBER_PADDING.min &&
    stored.padding <= NUMBER_PADDING.max
      ? stored.padding
      : NUMBER_PADDING.default;
  return { prefix, padding };
}

/** Every kind, normalised. */
export function normalizeNumberingSettings(numbering: unknown): NumberingSettings {
  return Object.fromEntries(
    NUMBERED_DOCUMENTS.map((kind) => [kind, documentNumbering(numbering, kind)]),
  ) as NumberingSettings;
}

/**
 * Whether documents carry their branch's code after the prefix
 * (`numbering.branchCode`, off by default): SAL-MALL-000001. Each branch
 * then counts on its own, from 1; a branch without a code keeps the plain
 * prefix. Setup documents (journals, opening balances and dues) never do.
 */
export function numberingUsesBranchCode(numbering: unknown): boolean {
  return isRecord(numbering) && numbering.branchCode === true;
}

/** "SAL-000001": what the next document of a kind would look like. */
export function previewDocumentNumber(numbering: DocumentNumbering, sequence = 1): string {
  return `${numbering.prefix}${String(Math.max(0, Math.trunc(sequence))).padStart(numbering.padding, "0")}`;
}

/**
 * Validates a Settings → Numbering save in place: prefixes upper-cased,
 * letters, digits and dashes only; padding a whole number in bounds; and no
 * two kinds sharing a prefix in the same save, which would print the same
 * number on a sale and a return.
 */
export function numberingProblems(data: Record<string, unknown>): SectionProblems {
  const problems: SectionProblems = {};
  if (has(data, "branchCode") && typeof data.branchCode !== "boolean") {
    addProblem(problems, "numbering.branchCode", "Branch code in numbers is on or off");
  }
  const seen = new Map<string, NumberedDocument>();
  for (const kind of NUMBERED_DOCUMENTS) {
    if (!has(data, kind)) continue;
    const entry = data[kind];
    if (!isRecord(entry)) {
      addProblem(problems, `numbering.${kind}`, `${kind} must be a prefix and a padding`);
      continue;
    }
    const cleaned: Record<string, unknown> = {};
    if (has(entry, "prefix")) {
      const prefix = typeof entry.prefix === "string" ? entry.prefix.trim().toUpperCase() : "";
      if (!PREFIX_PATTERN.test(prefix)) {
        addProblem(
          problems,
          `numbering.${kind}.prefix`,
          `A prefix is 1 to ${MAX_NUMBER_PREFIX_LENGTH} letters, digits or dashes`,
        );
      } else {
        const other = seen.get(prefix);
        if (other) {
          addProblem(
            problems,
            `numbering.${kind}.prefix`,
            `${kind} and ${other} cannot share the prefix ${prefix}`,
          );
        }
        seen.set(prefix, kind);
        cleaned.prefix = prefix;
      }
    }
    if (has(entry, "padding")) {
      const padding = entry.padding;
      if (
        typeof padding !== "number" ||
        !Number.isInteger(padding) ||
        padding < NUMBER_PADDING.min ||
        padding > NUMBER_PADDING.max
      ) {
        addProblem(
          problems,
          `numbering.${kind}.padding`,
          `Padding is a whole number of digits between ${NUMBER_PADDING.min} and ${NUMBER_PADDING.max}`,
        );
      } else {
        cleaned.padding = padding;
      }
    }
    data[kind] = cleaned;
  }
  return problems;
}

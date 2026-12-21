import { formatPartyPhone } from "@/lib/parties/contact";
import { isRecord } from "@/lib/utils";
import {
  addProblem,
  has,
  readBoolean,
  readText,
  requireBoolean,
  requireText,
  type SectionProblems,
} from "./shared";

/**
 * Settings → Receipt: the slip a till prints (and emails). Client-safe: the
 * tab previews with `resolveReceiptTemplate`, and T1's printer and receipt
 * sender read the same function, so the preview and the paper cannot differ.
 *
 * The business prints its own name and details (Settings → General); a
 * branch may override the address, phone and email it prints, and its own
 * header and footer lines replace the business's when it has them
 * (`Location.receiptHeader`/`receiptFooter`).
 */
export const RECEIPT_PAPER_WIDTHS = [58, 80] as const;
export type ReceiptPaperWidth = (typeof RECEIPT_PAPER_WIDTHS)[number];

export const RECEIPT_TEXT_MAX = 500;

export interface ReceiptSettings {
  paperWidth: ReceiptPaperWidth;
  showLogo: boolean;
  /** Printed instead of the business logo; empty prints the business logo. */
  logoUrl: string;
  header: string;
  footer: string;
  /** One line per tax rate under the totals. */
  showTaxBreakdown: boolean;
  /** G1/G2: the business's tax number (Settings → Tax) and the customer's, when they have them. */
  showTaxNumbers: boolean;
  /** G11: each tax rate on a line of its own ("VAT 15%", "SD 10%") in place of one tax line. Off by default. */
  showTaxByRate: boolean;
  /** The customer's points after the sale, when loyalty is on (L1). */
  showLoyaltyBalance: boolean;
  /** v1.1 (W5-T2, Posmic PR #83): a restaurant sale made on a table prints the table ("Table T4"). On by default; a sale with no table prints nothing either way. */
  showTableNumber: boolean;
}

export const DEFAULT_RECEIPT_SETTINGS: ReceiptSettings = {
  paperWidth: 80,
  showLogo: true,
  logoUrl: "",
  header: "",
  footer: "",
  showTaxBreakdown: true,
  // G1/G2: off until switched on, so a receipt prints as it always did.
  showTaxNumbers: false,
  showTaxByRate: false,
  showLoyaltyBalance: true,
  showTableNumber: true,
};

export function isReceiptPaperWidth(value: unknown): value is ReceiptPaperWidth {
  return (RECEIPT_PAPER_WIDTHS as readonly unknown[]).includes(value);
}

export function normalizeReceiptSettings(raw: unknown): ReceiptSettings {
  const stored = isRecord(raw) ? raw : {};
  const defaults = DEFAULT_RECEIPT_SETTINGS;
  return {
    paperWidth: isReceiptPaperWidth(stored.paperWidth) ? stored.paperWidth : defaults.paperWidth,
    showLogo: readBoolean(stored.showLogo, defaults.showLogo),
    logoUrl: readText(stored.logoUrl, 2048),
    header: readText(stored.header, RECEIPT_TEXT_MAX),
    footer: readText(stored.footer, RECEIPT_TEXT_MAX),
    showTaxBreakdown: readBoolean(stored.showTaxBreakdown, defaults.showTaxBreakdown),
    showTaxNumbers: readBoolean(stored.showTaxNumbers, defaults.showTaxNumbers),
    showTaxByRate: readBoolean(stored.showTaxByRate, defaults.showTaxByRate),
    showLoyaltyBalance: readBoolean(stored.showLoyaltyBalance, defaults.showLoyaltyBalance),
    showTableNumber: readBoolean(stored.showTableNumber, defaults.showTableNumber),
  };
}

/** Validates a Settings → Receipt save in place. */
export function receiptProblems(data: Record<string, unknown>): SectionProblems {
  const problems: SectionProblems = {};
  if (has(data, "paperWidth")) {
    const width = Number(data.paperWidth);
    if (!isReceiptPaperWidth(width)) {
      addProblem(problems, "receipt.paperWidth", "Paper width is 58 or 80 mm");
    } else {
      data.paperWidth = width;
    }
  }
  for (const key of ["showLogo", "showTaxBreakdown", "showTaxNumbers", "showTaxByRate", "showLoyaltyBalance", "showTableNumber"]) {
    requireBoolean(data, key, problems, `receipt.${key}`);
  }
  requireText(data, "header", RECEIPT_TEXT_MAX, problems, "receipt.header");
  requireText(data, "footer", RECEIPT_TEXT_MAX, problems, "receipt.footer");
  requireText(data, "logoUrl", 2048, problems, "receipt.logoUrl");
  if (typeof data.logoUrl === "string" && data.logoUrl && !/^(https?:\/\/|\/)/i.test(data.logoUrl)) {
    addProblem(problems, "receipt.logoUrl", "The logo must be a web address or an uploaded image");
  }
  return problems;
}

/** What the till prints at the top and bottom of a slip, after every override. */
export interface ReceiptTemplate {
  paperWidth: ReceiptPaperWidth;
  /** BT port wave 8: posmic's receipt options the restaurant till reads; Posify's receipt sets neither (same items stay apart, dates in its own format). */
  mergeSameItems?: boolean;
  dateFormat?: "dd/MM/yyyy" | "MM/dd/yyyy" | "yyyy-MM-dd";
  /** Null when the logo is off or there is none. */
  logoUrl: string | null;
  businessName: string;
  address: string;
  phone: string;
  email: string;
  /** The branch's name and code, for the "served at" line. */
  branchName: string;
  branchCode: string;
  header: string;
  footer: string;
  showTaxBreakdown: boolean;
  /** G1/G2: print the tax numbers (the business's below, the customer's on the sale). Absent (a snapshot from before G1): off. */
  showTaxNumbers?: boolean;
  /** G11: one line per tax rate. Absent: off. */
  showTaxByRate?: boolean;
  /** G1: what the business's tax number is called ("VAT No."); empty: the receipt's own word. */
  taxNumberLabel?: string;
  /** G1: the business's tax number — the branch's own when it has one; empty prints none. */
  taxNumber?: string;
  showLoyaltyBalance: boolean;
  /** v1.1 (W5-T2): print the sale's table. Absent (a till snapshot from before it): on, as it is by default. */
  showTableNumber?: boolean;
}

export interface ReceiptBranchIdentity {
  name?: string | null;
  code?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  receiptHeader?: string | null;
  receiptFooter?: string | null;
  /** G1: the branch's own tax registration (a GSTIN per state). */
  taxRegistrationNumber?: string | null;
}

/**
 * The slip's identity for a sale at a branch. A branch that says where it is
 * prints that, line for line: its own address, phone and email replace the
 * business's when it has them, so a receipt from the second shop never sends
 * a customer to the first. Its header and footer replace the business's.
 */
export function resolveReceiptTemplate(
  settings: {
    general?: {
      storeName?: string | null;
      storeAddress?: string | null;
      storePhone?: string | null;
      storeEmail?: string | null;
      logoUrl?: string | null;
    } | null;
    receipt?: unknown;
    /** G1: Settings → Tax's registration. */
    tax?: { registrationLabel?: string | null; registrationNumber?: string | null } | null;
  },
  branch?: ReceiptBranchIdentity | null,
): ReceiptTemplate {
  const receipt = normalizeReceiptSettings(settings.receipt);
  const general = settings.general ?? {};
  const own = (value: string | null | undefined) => (typeof value === "string" ? value.trim() : "");
  const logo = receipt.logoUrl || own(general.logoUrl);
  return {
    paperWidth: receipt.paperWidth,
    logoUrl: receipt.showLogo && logo ? logo : null,
    businessName: own(general.storeName),
    address: own(branch?.address) || own(general.storeAddress),
    // Kept in E.164; printed as "+880 1711-223344". One that does not parse prints as stored.
    phone: formatPartyPhone(own(branch?.phone) || own(general.storePhone)),
    email: own(branch?.email) || own(general.storeEmail),
    branchName: own(branch?.name),
    branchCode: own(branch?.code),
    header: own(branch?.receiptHeader) || receipt.header,
    footer: own(branch?.receiptFooter) || receipt.footer,
    showTaxBreakdown: receipt.showTaxBreakdown,
    showTaxNumbers: receipt.showTaxNumbers,
    showTaxByRate: receipt.showTaxByRate,
    taxNumberLabel: own(settings.tax?.registrationLabel),
    taxNumber: own(branch?.taxRegistrationNumber) || own(settings.tax?.registrationNumber),
    showLoyaltyBalance: receipt.showLoyaltyBalance,
    showTableNumber: receipt.showTableNumber,
  };
}

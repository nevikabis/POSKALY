import type { B2bLineJson, PortalUserRole } from "@/lib/pg/schema";

/**
 * CG3 W3-T10 (COM-B2, COM-B5, COM-B6, COM-B7): the B2B portal's pure rules, with no database: what each role may do,
 * when an order waits for an approver, how a pasted quick order is read, and how a request is numbered.
 */

export const B2B_FEATURE = "crm.b2b_portal";
export const B2B_PERMISSIONS = { manage: "b2b.manage", viewCustomers: "customers.view", editCustomers: "customers.edit" } as const;

export type B2bRight = "order" | "approve" | "view";

const RIGHTS: Record<PortalUserRole, readonly B2bRight[]> = {
  buyer: ["order", "view"],
  approver: ["order", "approve", "view"],
  viewer: ["view"],
};

export function roleCan(role: PortalUserRole, right: B2bRight): boolean {
  return RIGHTS[role].includes(right);
}

const round4 = (value: number): number => Math.round((value + Number.EPSILON) * 10_000) / 10_000;

export interface ApprovalLimits {
  /** The buyer's own limit; null: the company default. */
  userLimit: number | null;
  /** The company default; null: buyers never need an approver. */
  companyLimit: number | null;
}

/** The order total above which this role's orders wait for an approver; null: never (approvers, or no limit set). */
export function approvalLimitOf(role: PortalUserRole, limits: ApprovalLimits): number | null {
  if (role !== "buyer") return null;
  return limits.userLimit ?? limits.companyLimit;
}

export interface ApprovalVerdict {
  needed: boolean;
  limit: number | null;
  /** How far over the limit (0 when not needed). */
  overBy: number;
}

/** Strictly above the limit waits: an order of exactly the limit goes through. */
export function approvalVerdict(total: number, role: PortalUserRole, limits: ApprovalLimits): ApprovalVerdict {
  const limit = approvalLimitOf(role, limits);
  if (limit === null || !(total > limit)) return { needed: false, limit, overBy: 0 };
  return { needed: true, limit, overBy: round4(total - limit) };
}

/** "R-0017": the business's running number, four digits at least. */
export function requestNumberOf(seq: number): string {
  return `R-${String(seq).padStart(4, "0")}`;
}

/** The banner on the portal-users table: buyers whose orders could wait, and nobody who can approve. */
export function noApproverWarning(users: ReadonlyArray<{ role: PortalUserRole; status: string; approvalOver: number | null }>, companyLimit: number | null): boolean {
  const live = users.filter((user) => user.status !== "off");
  const approvers = live.some((user) => user.role === "approver" && user.status === "active");
  const limited = live.some((user) => user.role === "buyer" && (user.approvalOver ?? companyLimit) !== null);
  return limited && !approvers;
}

// ── Quick order ──────────────────────────────────────────────────────────────

export interface QuickOrderLine {
  /** The row's number in the pasted text, from 1. */
  row: number;
  sku: string;
  qty: number;
}

export interface QuickOrderParse {
  lines: QuickOrderLine[];
  errors: Array<{ row: number; message: string }>;
}

export const QUICK_ORDER_MAX_LINES = 300;

function stripQuotes(value: string): string {
  return value.trim().replace(/^"(.*)"$/, "$1").trim();
}

/**
 * Pasted text or a CSV: one `SKU, quantity` a line, separated by a comma, semicolon, tab or space. A first line that
 * reads "sku, quantity" is a header and skipped. The same SKU twice is added up. Errors name the row ("Line 4 has no
 * quantity"); good lines are still returned so the page can show both.
 */
export function parseQuickOrder(text: string): QuickOrderParse {
  const lines: QuickOrderLine[] = [];
  const errors: QuickOrderParse["errors"] = [];
  const bySku = new Map<string, QuickOrderLine>();
  const rows = String(text ?? "").split(/\r?\n/);
  let used = 0;
  rows.forEach((raw, index) => {
    const row = index + 1;
    const trimmed = raw.trim();
    if (!trimmed) return;
    const parts = trimmed.split(/[,;\t]+/).flatMap((part, position, all) => (all.length === 1 ? part.trim().split(/\s+/) : [part])).map(stripQuotes).filter((part) => part !== "");
    const sku = parts[0] ?? "";
    if (used === 0 && /^(sku|code|item)$/i.test(sku) && parts[1] !== undefined && !/^\d/.test(parts[1])) return;
    used += 1;
    if (parts.length < 2) {
      errors.push({ row, message: `Line ${row} has no quantity` });
      return;
    }
    const qty = Number(parts[1]!.replace(/,/g, "."));
    if (!Number.isFinite(qty) || qty <= 0) {
      errors.push({ row, message: `Line ${row} has a quantity that is not a number above 0` });
      return;
    }
    if (sku.length > 80) {
      errors.push({ row, message: `Line ${row} has a code that is too long` });
      return;
    }
    const key = sku.toLowerCase();
    const earlier = bySku.get(key);
    if (earlier) {
      earlier.qty = Math.round((earlier.qty + qty) * 1e6) / 1e6;
      return;
    }
    const line = { row, sku, qty: Math.round(qty * 1e6) / 1e6 };
    bySku.set(key, line);
    lines.push(line);
  });
  if (lines.length > QUICK_ORDER_MAX_LINES) {
    errors.push({ row: 0, message: `At most ${QUICK_ORDER_MAX_LINES} lines at a time` });
    lines.length = QUICK_ORDER_MAX_LINES;
  }
  return { lines, errors };
}

/** A quantity raised to a whole number of packs ("Rounded up to 12"); a pack of 1 or none changes nothing. */
export function roundUpToPack(qty: number, pack: number | null | undefined): { qty: number; rounded: boolean } {
  if (!pack || pack <= 1) return { qty, rounded: false };
  const packs = Math.ceil(qty / pack - 1e-9);
  const next = packs * pack;
  return { qty: next, rounded: next !== qty };
}

/** Lines of one item added up (the cart never holds the same item twice). */
export function mergeLines(lines: readonly B2bLineJson[]): B2bLineJson[] {
  const merged = new Map<string, B2bLineJson>();
  for (const line of lines) {
    const key = `${line.productId}:${line.variantId ?? ""}`;
    const earlier = merged.get(key);
    if (earlier) earlier.qty = Math.round((earlier.qty + line.qty) * 1e6) / 1e6;
    else merged.set(key, { productId: line.productId, variantId: line.variantId ?? null, qty: line.qty });
  }
  return [...merged.values()];
}

/** The segments of an order's tracker (COM-B9): which are reached for a status and whether it needed approval. */
export function orderSteps(input: { status: string; approvedByPerson: boolean; delivered: number; ordered: number; invoiced: boolean }): Array<{ id: string; state: "done" | "current" | "later" }> {
  const rank: Record<string, number> = { draft: 1, confirmed: 2, partly_delivered: 3, delivered: 4, closed: 4, cancelled: 0 };
  const reached = rank[input.status] ?? 0;
  const steps: Array<{ id: string; reached: boolean }> = [
    { id: "placed", reached: reached >= 1 },
    ...(input.approvedByPerson ? [{ id: "approved", reached: reached >= 1 }] : []),
    { id: "confirmed", reached: reached >= 2 },
    { id: "delivered", reached: reached >= 4 || (input.ordered > 0 && input.delivered >= input.ordered) },
    { id: "invoiced", reached: input.invoiced },
  ];
  const firstOpen = steps.findIndex((step) => !step.reached);
  return steps.map((step, index) => ({ id: step.id, state: step.reached ? "done" : index === firstOpen ? "current" : "later" }));
}

/**
 * The currency a company's figures are written in: its open invoice's, else the business's own. Never a guess: a statement
 * with nothing owed answered "" and the page fell back to USD, so a taka shop's buyer read "$0.00" (E-C-2).
 */
export function businessCurrency(invoiceCurrency: string | null | undefined, settings: { general?: { defaultCurrency?: string } }): string {
  return invoiceCurrency || settings.general?.defaultCurrency || "";
}

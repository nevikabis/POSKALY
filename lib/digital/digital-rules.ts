import { createHash, createHmac, randomBytes } from "node:crypto";
import { MAX_FULFILMENT_TRIES, type DeliveryChannelsJson, type DeliveryKind, type FulfilmentStatus, type HoldReason } from "@/lib/pg/schema";

/**
 * CG3 W3-T7 (G9.1 to G9.3; design/IN-DG.md DG1 to DG7, F9, F10): the pure rules of digital goods. No database, no clock but
 * the one passed in, so every rule is tested alone.
 */

export const DIGITAL_GOODS_FEATURE = "digital.goods";
export const DIGITAL_KEYS = { manage: "digital.manage", fulfil: "digital.fulfil", approve: "digital.approve", claims: "digital.claims" } as const;
/** BT T2 Digital Goods (D-772): the type-only feature (F1, a digital goods shop's) behind the review hold and its routes. */
export const DIGITAL_REVIEW_FEATURE = "digital.review";

/** A download link's token: `d` and 24 URL-safe characters. */
export const DOWNLOAD_TOKEN = /^d[A-Za-z0-9_-]{24}$/;

export function newDownloadToken(): string {
  return `d${randomBytes(18).toString("base64url")}`;
}

/** A code as a supplier wrote it: trimmed; case and inner characters are kept (a code is case-sensitive). */
export const normaliseCode = (raw: string): string => raw.trim();

/** sha-256 of the code with the tenant's salt: how a duplicate is found without opening a sealed code. */
export function codeHash(code: string, tenantId: number): string {
  return createHash("sha256").update(`posmic-code:${tenantId}:${normaliseCode(code)}`).digest("hex");
}

/** "ABCD…7Q2X" for a long code, "AB…YZ" for a short one, dots for a very short one: what a list may show. */
export function maskCode(code: string): string {
  const value = normaliseCode(code);
  if (value.length >= 12) return `${value.slice(0, 4)}…${value.slice(-4)}`;
  if (value.length >= 6) return `${value.slice(0, 2)}…${value.slice(-2)}`;
  return "••••";
}

/** A phone as "•••• 4521", an email as "a•••@example.com": what the log and the receipt keep of where it went. */
export function maskDestination(value: string | null | undefined): string | null {
  const text = (value ?? "").trim();
  if (!text) return null;
  const at = text.indexOf("@");
  if (at > 0) return `${text.slice(0, 1)}•••${text.slice(at)}`;
  const digits = text.replace(/\D/g, "");
  return digits.length >= 4 ? `•••• ${digits.slice(-4)}` : "••••";
}

// ── Reading a supplier's file (DG4) ─────────────────────────────────────────────────────────────────────────────

export interface ParsedCode {
  line: number;
  code: string;
  /** `YYYY-MM-DD` or null. */
  expiresOn: string | null;
}

export interface ParsedCodeFile {
  rows: ParsedCode[];
  /** Repeated inside the file (the second and later copies). */
  duplicatesInFile: number;
  errors: Array<{ line: number; message: string }>;
}

export const MAX_IMPORT_CODES = 20_000;
export const MAX_CODE_LENGTH = 200;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function splitCsv(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      cells.push(cell);
      cell = "";
    } else cell += char;
  }
  cells.push(cell);
  return cells.map((value) => value.trim());
}

/**
 * Reads a file of codes: one a line, or a CSV whose first line names the columns `code`, and optionally `expires` and `pin`
 * (a pin is kept with its code: "CODE (PIN 1234)"). Blank lines are skipped; a line with no code is an error naming it.
 */
export function parseCodeFile(text: string): ParsedCodeFile {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const result: ParsedCodeFile = { rows: [], duplicatesInFile: 0, errors: [] };
  const header = lines[0] ? splitCsv(lines[0]).map((cell) => cell.toLowerCase()) : [];
  const codeAt = header.indexOf("code");
  const hasHeader = codeAt >= 0;
  const expiresAt = hasHeader ? header.findIndex((cell) => cell === "expires" || cell === "expiry" || cell === "expires_on") : -1;
  const pinAt = hasHeader ? header.indexOf("pin") : -1;
  const seen = new Set<string>();
  for (let index = hasHeader ? 1 : 0; index < lines.length; index += 1) {
    const raw = lines[index]!;
    if (!raw.trim()) continue;
    const lineNo = index + 1;
    const cells = hasHeader ? splitCsv(raw) : [raw.trim()];
    const base = normaliseCode(cells[hasHeader ? codeAt : 0] ?? "");
    if (!base) {
      result.errors.push({ line: lineNo, message: "empty code" });
      continue;
    }
    const pin = pinAt >= 0 ? (cells[pinAt] ?? "").trim() : "";
    const code = pin ? `${base} (PIN ${pin})` : base;
    if (code.length > MAX_CODE_LENGTH) {
      result.errors.push({ line: lineNo, message: `code longer than ${MAX_CODE_LENGTH} characters` });
      continue;
    }
    const expires = expiresAt >= 0 ? (cells[expiresAt] ?? "").trim() : "";
    if (expires && !DAY.test(expires)) {
      result.errors.push({ line: lineNo, message: "expires must be YYYY-MM-DD" });
      continue;
    }
    if (seen.has(code)) {
      result.duplicatesInFile += 1;
      continue;
    }
    seen.add(code);
    result.rows.push({ line: lineNo, code, expiresOn: expires || null });
  }
  return result;
}

// ── Retries and links (F9) ──────────────────────────────────────────────────────────────────────────────────────

/** Seconds to wait after a failed try (1-based): six tries in all, spread over about a day. */
export const RETRY_DELAYS_SECONDS = [600, 1800, 7200, 21600, 43200] as const;

/** When the next try is, or null when the tries are used up (the delivery stops and an alert goes out). */
export function nextTryAt(triesDone: number, now: Date): Date | null {
  if (triesDone >= MAX_FULFILMENT_TRIES) return null;
  const delay = RETRY_DELAYS_SECONDS[Math.min(triesDone, RETRY_DELAYS_SECONDS.length) - 1];
  return delay === undefined ? null : new Date(now.getTime() + delay * 1000);
}

export const linkExpiresAt = (now: Date, hours: number): Date => new Date(now.getTime() + hours * 3_600_000);

/** BT T2 Digital Goods (D-772): `held` (waiting for the shop's review) and `declined` (the review said no). */
export type DownloadState = "ok" | "expired" | "used_up" | "refunded" | "not_found" | "held" | "declined";

/** What the download page says about a link (DG6 "ended states"). Opening the page counts nothing; a download does. */
export function downloadState(
  fulfilment: { revokedAt: Date | null; linkExpiresAt: Date | null; downloadsUsed: number; maxDownloads: number | null; status?: FulfilmentStatus } | null,
  now: Date,
): DownloadState {
  if (!fulfilment) return "not_found";
  if (fulfilment.revokedAt) return "refunded";
  // BT T2 Digital Goods (D-772): nothing of a held or rejected unit opens, whatever its link says.
  if (fulfilment.status === "held") return "held";
  if (fulfilment.status === "rejected") return "declined";
  if (fulfilment.linkExpiresAt && fulfilment.linkExpiresAt.getTime() <= now.getTime()) return "expired";
  if (fulfilment.maxDownloads !== null && fulfilment.downloadsUsed >= fulfilment.maxDownloads) return "used_up";
  return "ok";
}

// ── The provider call (G9.2) ────────────────────────────────────────────────────────────────────────────────────

/**
 * The header the shop's provider checks: `t=<unix seconds>,v1=<hex hmac-sha256 of "t.body">`. A body is replayable for no more
 * than the provider's own tolerance of `t`.
 */
export function signProviderBody(secret: string, body: string, now: Date): string {
  const t = Math.floor(now.getTime() / 1000);
  const digest = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return `t=${t},v1=${digest}`;
}

export function providerBody(input: { action: "create" | "revoke"; fulfilmentId: string; saleNumber: string; productId: string; productName: string; unitNo: number; customer: { id: string | null; name: string | null; phone: string | null; email: string | null } | null }): string {
  return JSON.stringify({ v: 1, action: input.action, fulfilmentId: input.fulfilmentId, sale: input.saleNumber, product: { id: input.productId, name: input.productName }, unit: input.unitNo, customer: input.customer });
}

// ── Channels and texts ──────────────────────────────────────────────────────────────────────────────────────────

/** The channels a delivery can use: switched on by the item and reachable for this customer (the receipt is always on). */
export function usableChannels(channels: DeliveryChannelsJson, customer: { phone: string | null; email: string | null; hasPortal: boolean } | null): Array<"sms" | "email" | "portal"> {
  if (!customer) return [];
  const out: Array<"sms" | "email" | "portal"> = [];
  if (channels.sms && customer.phone) out.push("sms");
  if (channels.email && customer.email) out.push("email");
  if (channels.portal && customer.hasPortal) out.push("portal");
  return out;
}

/** Messages D1 to D3 (design/IN-DG.md § Messages). BT T3 (D-773): where it works follows, when it does not work everywhere. */
export function deliveryMessage(kind: "code" | "file" | "credit", values: { shop: string; product: string; code?: string; link?: string; until?: string; amount?: string; region?: string | null }): string {
  const region = values.region ? ` ${values.region}.` : "";
  if (kind === "code") return `${values.shop}: your code for ${values.product} is ${values.code ?? ""}. Keep it safe.${region}`;
  if (kind === "file") return `${values.shop}: download ${values.product} here: ${values.link ?? ""} (until ${values.until ?? ""})${region}`;
  return `${values.shop}: ${values.amount ?? ""} credit for ${values.product} is on your account.${region}`;
}

/** BT T3 Digital Goods (D-773): a receipt line with where it works beside it ("… · Code X · Works only in USA"). */
export const withRegion = (line: string, region: string | null | undefined): string => (region ? `${line} · ${region}` : line);

/** DG7: the line a digital item gets on the receipt, under "Digital items". */
export function receiptLineFor(input: { delivery: DeliveryKind; product: string; code?: string | null; printOnReceipt: boolean; sentTo?: string | null; link?: string | null; until?: string | null; amount?: string | null }): string {
  if (input.delivery === "code") {
    if (input.printOnReceipt && input.code) return `${input.product} · Code ${input.code}`;
    return input.sentTo ? `${input.product} · sent by SMS to ${input.sentTo}` : `${input.product} · code sent`;
  }
  if (input.delivery === "file") return `Download: scan the code or open ${input.link ?? ""}${input.until ? ` · until ${input.until}` : ""}`.trim();
  if (input.delivery === "credit") return `${input.product} · ${input.amount ?? ""} credit added`.trim();
  return `${input.product} · delivered to your account`;
}

/** BT T2 Digital Goods (D-772): what the receipt says of a unit held for review (never the code or the link). */
export function heldReceiptLine(product: string): string {
  return `${product} · waiting for the shop's check: sent once approved`;
}

/** BT T2 Digital Goods (D-772): what the receipt says of a unit the review rejected. */
export function rejectedReceiptLine(product: string): string {
  return `${product} · not delivered: refund due`;
}

/**
 * BT T2 Digital Goods (D-772): why a sale's digital units are held for review, from the shop's rule. `amount`: the digital
 * lines come to more than `holdOver` (equal is not over). `first_order`: the rule is on and the sale names a customer with
 * no earlier sale that was not voided; a walk-in sale (no customer) has no history to judge, so this rule leaves it alone.
 */
export function reviewHoldReasons(input: { digitalAmount: number; holdOver: number | null; holdFirstOrder: boolean; customerId: string | null; customerHasEarlierSale: boolean }): HoldReason[] {
  const reasons: HoldReason[] = [];
  if (input.holdOver !== null && Number.isFinite(input.holdOver) && input.digitalAmount > input.holdOver + 1e-9) reasons.push("amount");
  if (input.holdFirstOrder && input.customerId && !input.customerHasEarlierSale) reasons.push("first_order");
  return reasons;
}

// ── BT T3 Digital Goods (D-773): the daily limit and the block ─────────────────────────────────────────────────────

/** The most units one sale line delivers (fulfilment makes one row per unit). */
export const MAX_UNITS_PER_LINE = 50;

/** A line's units as fulfilment makes them: whole, at least one, at most {@link MAX_UNITS_PER_LINE}. */
export const digitalUnitsOf = (qty: number): number => Math.max(1, Math.min(MAX_UNITS_PER_LINE, Math.floor(Number(qty) || 0)));

/** Whether a sale takes the day over the limit (the limit itself is allowed). */
export const overDailyLimit = (input: { limit: number; already: number; adding: number }): boolean => input.already + input.adding > input.limit;

/**
 * Why a line is refused or held: "Steam card 50 USD: 3 a day per customer. Rahim bought 2 today and can buy 1 more." A walk-in
 * sale (no customer): "… 3 a day per customer, so at most 3 in one sale to a walk-in customer."
 */
export function dailyLimitText(input: { product: string; limit: number; already: number; customer: string | null }): string {
  const head = `${input.product}: ${input.limit} a day per customer`;
  if (input.customer === null) return `${head}, so at most ${input.limit} in one sale to a walk-in customer.`;
  const left = Math.max(0, input.limit - input.already);
  return `${head}. ${input.customer} bought ${input.already} today and can buy ${left === 0 ? "no more" : `${left} more`}.`;
}

/** Why a blocked customer's digital lines are refused: "Rahim is blocked from buying digital items (chargeback)." */
export function blockedText(customer: string | null, reason: string): string {
  return `${customer ?? "This customer"} is blocked from buying digital items (${reason}).`;
}

/** The pool is low when its available codes fall to the alert or under (DG1, DG3). */
export const isLowPool = (available: number, alertAt: number): boolean => available <= alertAt;

/** Whether a delivery setup is complete enough to sell (DG2's "Ready" pill). */
export function itemIsReady(item: { delivery: DeliveryKind; poolId: string | null; fileKey: string | null; hasEndpoint: boolean; creditAmount: number | null; creditUnit: string | null }): boolean {
  switch (item.delivery) {
    case "code":
      return item.poolId !== null;
    case "file":
      return item.fileKey !== null;
    case "provider":
      return item.hasEndpoint;
    case "credit":
      return item.creditAmount !== null && item.creditAmount > 0 && item.creditUnit !== null;
  }
}

/** A provider address must be https with a host: the server refuses anything else (and private hosts at the call). */
export function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.length > 0 && !url.username && !url.password;
  } catch {
    return false;
  }
}

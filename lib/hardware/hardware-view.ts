/**
 * BT Lane H Hardware (D-776): the hardware screens' wire types (decimals arrive as strings, D-101) and their pure steps.
 * Client-safe: no server import.
 */

export type Decimal = string | number;
export const num = (value: Decimal | null | undefined): number => (value === null || value === undefined || value === "" ? 0 : Number(value));
export const numOrNull = (value: Decimal | null | undefined): number | null => (value === null || value === undefined || value === "" ? null : Number(value));

export interface Piece {
  id: string;
  code: string;
  productId: string;
  productName: string;
  variantId: string | null;
  variantName: string | null;
  locationId: string;
  locationName: string;
  length: Decimal;
  unitSymbol: string;
  status: "in_stock" | "cut" | "sold" | "scrapped" | "void";
  source: "registered" | "cut" | "remnant" | "return";
  parentPieceId: string | null;
  cutJobId: string | null;
  saleId: string | null;
  bin: string | null;
  note: string | null;
  createdAt: string;
}

export interface CutPlanWire {
  startLength: Decimal;
  cuts: Decimal[];
  cutTotal: Decimal;
  sawLoss: Decimal;
  wastage: Decimal;
  remnant: Decimal;
  keepsRemnant: boolean;
}

export interface CutJob extends Omit<CutPlanWire, "keepsRemnant"> {
  id: string;
  number: string;
  status: "done" | "reversed";
  pieceId: string;
  productId: string;
  remnantPieceId: string | null;
  cuttingFee: Decimal;
  saleId: string | null;
  note: string | null;
  pieces: Piece[];
  createdAt: string;
  reversedAt: string | null;
}

export interface CutDraft {
  cuts: string;
  kerf: string;
  wastage: string;
  minRemnant: string;
  cuttingFee: string;
  note: string;
}

export const blankCut = (): CutDraft => ({ cuts: "", kerf: "", wastage: "", minRemnant: "", cuttingFee: "", note: "" });

/** "2, 1.5 1" → [2, 1.5, 1]; null when a value is not a positive number. */
export function cutsOf(text: string): number[] | null {
  const parts = text.split(/[\s,;]+/).map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const values = parts.map(Number);
  return values.every((value) => Number.isFinite(value) && value > 0) ? values : null;
}

const optionalNumber = (text: string): number | undefined => (text.trim() === "" ? undefined : Number(text));

/** The cut route's body from the dialog's draft (null: the cuts are not readable). */
export function cutBodyOf(pieceId: string, draft: CutDraft, requestKey?: string): Record<string, unknown> | null {
  const cuts = cutsOf(draft.cuts);
  if (!cuts) return null;
  const body: Record<string, unknown> = { pieceId, cuts };
  for (const key of ["kerf", "wastage", "minRemnant", "cuttingFee"] as const) {
    const value = optionalNumber(draft[key]);
    if (value !== undefined) body[key] = value;
  }
  if (draft.note.trim()) body.note = draft.note.trim();
  if (requestKey) body.requestKey = requestKey;
  return body;
}

/** "6, 6, 6" or "3 × 6" → [6, 6, 6]. */
export function lengthsOf(text: string): number[] | null {
  const times = text.match(/^\s*(\d+)\s*[x×*]\s*([\d.]+)\s*$/i);
  if (times) {
    const count = Number(times[1]);
    const length = Number(times[2]);
    if (count > 0 && count <= 200 && length > 0) return Array.from({ length: count }, () => length);
    return null;
  }
  return cutsOf(text);
}

export interface Charge {
  id: string;
  docKind: "sale" | "quotation" | "sales_order";
  docId: string;
  code: "transport" | "loading" | "cutting" | "other";
  label: string;
  amount: Decimal;
  taxRate: Decimal | null;
  tax: Decimal;
  total: Decimal;
  state: "active" | "void" | "reversed" | "partly_reversed";
  reversedTotal: Decimal;
}

export const CHARGE_CODES = ["transport", "loading", "cutting", "other"] as const;

export interface ChargeSummaryRow {
  code: (typeof CHARGE_CODES)[number];
  count: number;
  amount: Decimal;
  tax: Decimal;
  total: Decimal;
  reversedTotal: Decimal;
  net: Decimal;
}

export interface WeighSlip {
  id: string;
  number: string;
  saleNumber: string;
  customerName: string | null;
  itemName: string;
  unitSymbol: string;
  grossQty: Decimal;
  tareQty: Decimal;
  netQty: Decimal;
  quotedQty: Decimal | null;
  qtyDifference: Decimal | null;
  unitPrice: Decimal;
  quotedAmount: Decimal | null;
  actualAmount: Decimal;
  amountDifference: Decimal | null;
  vehicleNumber: string | null;
  note: string | null;
  status: "active" | "void";
  printCount: number;
  issuedAt: string;
}

export interface WeighedSale {
  sale: { id: string; number: string; customerName: string | null; soldAt: string; status: string };
  lines: Array<{ saleLineId: string; itemName: string; unitSymbol: string; grossQty: Decimal; tareQty: Decimal; netQty: Decimal; unitPrice: Decimal; amount: Decimal; slip: WeighSlip | null }>;
}

/** The slip as label/value rows for printing (the same order as core's `weighSlipRows`). */
export function slipRows(slip: WeighSlip, money: (value: number) => string): Array<[string, string]> {
  const qty = (value: Decimal) => `${num(value)} ${slip.unitSymbol}`.trim();
  const rows: Array<[string, string]> = [
    ["Weigh slip", slip.number],
    ["Sale", slip.saleNumber],
    ["Date", slip.issuedAt.slice(0, 16).replace("T", " ")],
  ];
  if (slip.customerName) rows.push(["Customer", slip.customerName]);
  if (slip.vehicleNumber) rows.push(["Vehicle", slip.vehicleNumber]);
  rows.push(["Item", slip.itemName], ["Gross", qty(slip.grossQty)], ["Tare", qty(slip.tareQty)], ["Net", qty(slip.netQty)]);
  if (slip.quotedQty !== null) rows.push(["Quoted", qty(slip.quotedQty)], ["Difference", qty(slip.qtyDifference ?? 0)]);
  rows.push(["Rate", money(num(slip.unitPrice))], ["Amount", money(num(slip.actualAmount))]);
  if (slip.quotedAmount !== null) rows.push(["Quoted amount", money(num(slip.quotedAmount))], ["Adjusted by", money(num(slip.amountDifference))]);
  if (slip.note) rows.push(["Note", slip.note]);
  if (slip.printCount > 0) rows.push(["Copy", String(slip.printCount + 1)]);
  return rows;
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A self-contained 80 mm page of the slip. */
export function slipHtml(slip: WeighSlip, money: (value: number) => string): string {
  const rows = slipRows(slip, money)
    .map(([label, value]) => `<div class="row"><span>${escapeHtml(label)}</span><b>${escapeHtml(value)}</b></div>`)
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(slip.number)}</title><style>body{font-family:system-ui,sans-serif;max-width:300px;margin:12px auto;font-size:12px}.row{display:flex;justify-content:space-between;gap:12px;margin:4px 0}h1{font-size:15px;text-align:center;margin:0 0 8px}@media print{body{margin:0}}</style></head><body><h1>Weigh slip</h1>${rows}</body></html>`;
}

export interface Project {
  id: string;
  number: string;
  customerId: string;
  customerName: string;
  /** BT HP2 (D-750): the customer's trade type and its label. */
  tradeType?: string | null;
  tradeTypeLabel?: string | null;
  name: string;
  siteAddress: string | null;
  status: "open" | "completed" | "closed" | "cancelled";
  budget: Decimal | null;
  startOn: string | null;
  endOn: string | null;
  note: string | null;
  createdAt: string;
}

export interface ProjectStatement {
  project: Project;
  documents: Array<{ kind: "quotation" | "sales_order" | "delivery" | "sale" | "payment"; id: string; number: string; status: string; total: Decimal; due: Decimal | null; at: string; viaOrder: boolean }>;
  costs: Array<{ id: string; kind: string; day: string; description: string; amount: Decimal; status: "active" | "void" }>;
  figures: Record<string, Decimal | number | null>;
}

export interface ProjectDraft {
  customerId: string;
  name: string;
  siteAddress: string;
  budget: string;
  startOn: string;
  endOn: string;
  note: string;
}

export const blankProject = (): ProjectDraft => ({ customerId: "", name: "", siteAddress: "", budget: "", startOn: "", endOn: "", note: "" });

export function projectBodyOf(draft: ProjectDraft): Record<string, unknown> {
  return {
    ...(draft.customerId ? { customerId: draft.customerId } : {}),
    name: draft.name.trim(),
    siteAddress: draft.siteAddress.trim() || null,
    budget: draft.budget.trim() === "" ? null : Number(draft.budget),
    startOn: draft.startOn || null,
    endOn: draft.endOn || null,
    note: draft.note.trim() || null,
  };
}

export interface Vehicle {
  id: string;
  registration: string;
  name: string | null;
  capacityKg: Decimal | null;
  status: "active" | "maintenance" | "retired";
  defaultDriverId: string | null;
  defaultDriverName: string | null;
  note: string | null;
  openDeliveries: number;
}

export interface VehicleTrip {
  id: string;
  deliveryId: string;
  deliveryNumber: string;
  deliveryStatus: string;
  orderNumber: string;
  registration: string;
  driverName: string | null;
  loadKg: Decimal | null;
  status: "assigned" | "released";
  assignedAt: string;
}

export interface MaxLevel {
  locationId: string;
  locationName: string;
  maxQty: Decimal | null;
  onHand: Decimal;
  reorderLevel: Decimal | null;
  excess: Decimal;
}

/** The max-stock save's levels from the card's inputs (empty: cleared). */
export function maxLevelsBodyOf(drafts: Record<string, string>): Array<{ locationId: string; maxQty: number | null }> {
  return Object.entries(drafts).map(([locationId, text]) => ({ locationId, maxQty: text.trim() === "" ? null : Number(text) }));
}

export interface OverstockRow {
  productId: string;
  productName: string;
  variantName: string | null;
  locationName: string;
  onHand: Decimal;
  maxQty: Decimal;
  excess: Decimal;
}

export interface OverstockAlert {
  id: string;
  productName: string;
  locationName: string;
  day: string;
  onHand: Decimal;
  maxQty: Decimal;
  movementKind: string;
  status: "open" | "seen";
}

// ---------------------------------------------------------------- how the pages show things (POS-107 3E)

/** A length or weight as people read it: at most three decimals, grouped: 2.98, 1,250. */
export const lengthText = (value: Decimal | null | undefined, unit = ""): string => {
  const text = num(value).toLocaleString("en-US", { maximumFractionDigits: 3 });
  return unit ? `${text} ${unit}` : text;
};

export interface PieceGroup {
  key: string;
  productName: string;
  unitSymbol: string;
  pieces: Piece[];
  /** The lengths of the group's pieces added up, as the rows below show them. */
  total: number;
}

/** The pieces under their item (one band per item, variant included), in the order the server sent them. */
export function groupPieces(pieces: readonly Piece[]): PieceGroup[] {
  const groups = new Map<string, PieceGroup>();
  for (const piece of pieces) {
    const key = `${piece.productId}:${piece.variantId ?? ""}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, productName: piece.variantName ? `${piece.productName} / ${piece.variantName}` : piece.productName, unitSymbol: piece.unitSymbol, pieces: [], total: 0 };
      groups.set(key, group);
    }
    group.pieces.push(piece);
    group.total = Math.round((group.total + num(piece.length)) * 1000) / 1000;
  }
  return [...groups.values()];
}

/** The picture of one cut: what each part of the piece is, as shares of its length. */
export interface CutBarPart {
  kind: "cut" | "sawLoss" | "wastage" | "remnant";
  length: number;
}

export interface CutBar {
  /** True when the parts are only the lengths typed added up (no answer from the server yet). */
  preview: boolean;
  total: number;
  parts: CutBarPart[];
}

/**
 * The bar of the cut dialog: the server's preview when there is one (cuts, saw loss, wastage, the remnant it keeps), else the lengths
 * typed as they stand, with what is left of the piece as one part, marked `preview`. Nothing here decides what is cut.
 */
export function cutBarOf(pieceLength: number, typed: readonly number[] | null, plan: CutPlanWire | null): CutBar | null {
  if (plan) {
    const parts: CutBarPart[] = plan.cuts.map((cut) => ({ kind: "cut", length: num(cut) }));
    if (num(plan.sawLoss) > 0) parts.push({ kind: "sawLoss", length: num(plan.sawLoss) });
    if (num(plan.wastage) > 0) parts.push({ kind: "wastage", length: num(plan.wastage) });
    if (plan.keepsRemnant && num(plan.remnant) > 0) parts.push({ kind: "remnant", length: num(plan.remnant) });
    return { preview: false, total: num(plan.startLength), parts };
  }
  if (!typed || typed.length === 0) return null;
  const parts: CutBarPart[] = typed.map((cut) => ({ kind: "cut", length: cut }));
  const left = Math.round((pieceLength - typed.reduce((sum, cut) => sum + cut, 0)) * 1000) / 1000;
  if (left > 0) parts.push({ kind: "remnant", length: left });
  return { preview: true, total: pieceLength, parts };
}

/**
 * How a project's margin is shown (never how it is worked out: the server's `margin` and `profit` are used as they come). A margin
 * below -100 %, or one over less than 5 % invoiced of what was ordered (else quoted, else the budget), says nothing about the job
 * yet: the page then says by how much costs are ahead of invoices, when they are.
 */
export type MarginView = { kind: "margin"; percent: number } | { kind: "costsAhead"; by: number } | { kind: "none" };

export function marginViewOf(figures: Record<string, Decimal | number | null>): MarginView {
  const margin = figures.margin === null || figures.margin === undefined ? null : num(figures.margin as Decimal);
  const invoiced = num(figures.invoiced as Decimal);
  const profit = num(figures.profit as Decimal);
  const planned = [figures.ordered, figures.quoted, figures.budget].map((value) => num(value as Decimal)).find((value) => value > 0) ?? 0;
  const tooEarly = planned > 0 && invoiced < planned * 0.05;
  if (margin !== null && margin >= -100 && !tooEarly) return { kind: "margin", percent: margin };
  return profit < 0 ? { kind: "costsAhead", by: Math.round(-profit * 100) / 100 } : { kind: "none" };
}

/** What a vehicle's row says: on the road (open deliveries) outranks active; in repair and retired as they are. */
export function vehicleStateOf(vehicle: Pick<Vehicle, "status" | "openDeliveries">): "onRoad" | Vehicle["status"] {
  return vehicle.status === "active" && vehicle.openDeliveries > 0 ? "onRoad" : vehicle.status;
}

/** The charges statement's total line: each column added up over the rows as they are shown (cents, never floats drifting). */
export function chargeTotals(rows: readonly ChargeSummaryRow[]): { count: number; amount: number; tax: number; reversed: number; net: number } {
  const cents = (value: Decimal) => Math.round(num(value) * 100);
  const sum = (pick: (row: ChargeSummaryRow) => number) => rows.reduce((total, row) => total + pick(row), 0);
  return {
    count: sum((row) => row.count),
    amount: sum((row) => cents(row.amount)) / 100,
    tax: sum((row) => cents(row.tax)) / 100,
    reversed: sum((row) => cents(row.reversedTotal)) / 100,
    net: sum((row) => cents(row.net)) / 100,
  };
}

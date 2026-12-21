import type { POSCartItem } from "@/lib/pos/pos-types";
import { piecesLength } from "@/lib/invoice-charges/till-lines";
import { CHARGE_CODES, num, type Piece } from "./hardware-view";

/**
 * BT HF (D-761): the browser till's hardware steps, pure and client-safe (components/hardware/hardware-till.tsx draws them):
 *
 * - the piece picker: a hardware shop with `hardware.cut_pieces` on, adding an item that has pieces at the branch, picks
 *   which pieces go (shortest first); the line's quantity is their total length and it sends their ids. "Sell by length"
 *   adds the item as the till always did. Offline nothing is asked: the item sells by length.
 * - the Charges button (Settings → Inventory "Invoice charges"): transport, loading, cutting or other, an amount and a
 *   note, added as the custom line the sale writer reads (`charge: { code }`), taxed and printed as the sale's custom lines
 *   are; removed like any line before pay.
 */

export type ChargeCode = (typeof CHARGE_CODES)[number];

export interface PickPiece {
  id: string;
  code: string;
  length: number;
  unitSymbol: string;
  bin: string | null;
  remnant: boolean;
}

/** An item's pieces as the picker lists them: in stock, the shortest first (remnants before full lengths), by code after. */
export function pickerPieces(pieces: readonly Piece[], item: { productId: string; variantId?: string | null }): PickPiece[] {
  return pieces
    .filter((piece) => piece.status === "in_stock" && piece.productId === item.productId && String(piece.variantId ?? "") === String(item.variantId ?? ""))
    .map((piece) => ({ id: piece.id, code: piece.code, length: num(piece.length), unitSymbol: piece.unitSymbol, bin: piece.bin, remnant: piece.source === "remnant" }))
    .filter((piece) => piece.length > 0)
    .sort((a, b) => a.length - b.length || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}

/** The picked ids with this one in or out. */
export function togglePiece(picked: readonly string[], id: string): string[] {
  return picked.includes(id) ? picked.filter((one) => one !== id) : [...picked, id];
}

/** The picked pieces' total length (0 with none). */
export function pickedLength(pieces: readonly PickPiece[], picked: readonly string[]): number {
  return piecesLength(pieces.filter((piece) => picked.includes(piece.id)));
}

/** The key an item's availability is kept under (its variant's, if any). */
export const pieceKey = (productId: string, variantId?: string | null) => `${productId}:${variantId ?? ""}`;

/** The items that have a piece in stock (the availability the till checks before it asks). */
export function itemsWithPieces(pieces: readonly Piece[]): Set<string> {
  const keys = new Set<string>();
  for (const piece of pieces) if (piece.status === "in_stock" && num(piece.length) > 0) keys.add(pieceKey(piece.productId, piece.variantId));
  return keys;
}

/** Whether the till asks for pieces before the item goes in: on, online, and the item has pieces at the branch. */
export function shouldPickPieces(input: { on: boolean; offline: boolean; available: ReadonlySet<string> | null; productId: string; variantId?: string | null }): boolean {
  return input.on && !input.offline && input.available !== null && input.available.has(pieceKey(input.productId, input.variantId));
}

/**
 * What the cart line takes from the picked pieces: the pieces, their total length as its quantity (to the unit's places, never
 * below the total) and a line id of its own (a piece is sold once, so its first piece names the line). Null: none picked.
 */
export function piecedLineOf(extra: { pieces?: ReadonlyArray<{ id: string; code?: string; length: number }> } | null, decimals: number): { pieces: Array<{ id: string; code?: string; length: number }>; quantity: number; idSuffix: string } | null {
  const pieces = (extra?.pieces ?? []).filter((piece) => piece && piece.id && Number(piece.length) > 0);
  if (pieces.length === 0) return null;
  // The exact total, even finer than the unit's places (`decimals`): the server matches the pieces to the quantity exactly.
  void decimals;
  const quantity = piecesLength(pieces);
  return { pieces: pieces.map((piece) => ({ id: piece.id, ...(piece.code ? { code: piece.code } : {}), length: Number(piece.length) })), quantity, idSuffix: `~pc-${pieces[0]!.id}` };
}

export interface ChargeDraft {
  code: ChargeCode;
  amount: string;
  note: string;
}

export const blankCharge = (): ChargeDraft => ({ code: "transport", amount: "", note: "" });

/** A charge draft's problems (empty: it can be added). */
export function chargeDraftProblems(draft: ChargeDraft): Partial<Record<"code" | "amount" | "note", string>> {
  const problems: Partial<Record<"code" | "amount" | "note", string>> = {};
  if (!(CHARGE_CODES as readonly string[]).includes(draft.code)) problems.code = "Choose transport, loading, cutting or other";
  const amount = Number(draft.amount);
  if (!draft.amount.trim() || !Number.isFinite(amount) || amount <= 0) problems.amount = "The charge is more than nothing";
  if (draft.note.trim().length > 200) problems.note = "At most 200 characters";
  return problems;
}

/** The label a charge's line prints: its kind's words, then the note ("Transport charge · to the site"), at most 200. */
export function chargeLabelOf(kindLabel: string, note: string): string {
  const extra = note.trim();
  return (extra ? `${kindLabel} · ${extra}` : kindLabel).slice(0, 200);
}

/**
 * The cart line for a charge: its system product, one, at its amount (to the cent), in the group the sale charges that
 * product at this branch (posmic POS-107, 16ed5588c; null: tax-free), a line id of its own. Never more than one of it
 * (`maxStock` 1).
 */
export function chargeCartLine(draft: ChargeDraft, label: string, id: string, productId: string, taxGroupId: string | null = null): POSCartItem {
  const price = Math.round(Number(draft.amount) * 100) / 100;
  return {
    id: `charge-${id}`,
    // BT port wave 2: the charge code's system product (lib/invoice-charges/charge-products.ts).
    productId,
    kind: "service",
    name: label,
    price,
    listPrice: price,
    shelfPrice: price,
    quantity: 1,
    unit: { name: "", symbol: "", decimals: 0 } as POSCartItem["unit"],
    maxStock: 1,
    taxGroupId,
    chargeTax: true,
    charge: { code: draft.code },
  };
}

/** The charges already on the cart (their lines), in order. */
export function cartCharges(cart: readonly POSCartItem[]): POSCartItem[] {
  return cart.filter((line) => Boolean(line.charge));
}

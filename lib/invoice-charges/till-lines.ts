import { isChargeCode, type ChargeCode } from "./charge-rules";

/**
 * BT HF (D-761): what a till's cart line sends for hardware beside what `saleLinesFromCart` (pos/sale-math.ts, one call)
 * sends for any line, client-safe (the browser till and the offline queue send the same):
 *
 *   a charge's line   a custom line, no product: its `label` (the cart's name), its `price`, one, and `charge: { code }`
 *                     (the sale writer prices, taxes and rounds it as any custom line; sale-extras.ts records the charge);
 *   a pieced line     the cut pieces it sells (`pieceIds`) while their lengths still add up to its quantity; a quantity
 *                     changed since sells by length, as the line would with no pieces (the server refuses a mismatch).
 */

export interface TillLinePiece {
  id: string;
  code?: string;
  length: number;
}

export interface TillLineFacts {
  name: string;
  price: number;
  quantity: number;
  pieces?: readonly TillLinePiece[];
  charge?: { code: ChargeCode } | null;
}

const micro = (value: number) => Math.round(Number(value) * 1_000_000);

/** The pieces' total length, exact to the millionth (as the server adds them). */
export function piecesLength(pieces: readonly Pick<TillLinePiece, "length">[]): number {
  return pieces.reduce((sum, piece) => sum + micro(piece.length), 0) / 1_000_000;
}

/** The fields the line sends over the ones every line sends (empty for any other line). */
export function hardwareSaleLineOf(item: TillLineFacts): Record<string, unknown> {
  if (item.charge && isChargeCode(item.charge.code)) {
    // BT port wave 2: the line names its charge's system product (the cart line's), and always sends its price.
    return { price: item.price, qty: 1, charge: { code: item.charge.code } };
  }
  if (item.pieces?.length && micro(piecesLength(item.pieces)) === micro(item.quantity)) {
    return { pieceIds: item.pieces.map((piece) => piece.id) };
  }
  return {};
}

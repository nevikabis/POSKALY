/**
 * BT Wave 2 Lane H3 (D-785): lost and found's pure rules (no database).
 *
 * - The keep days count from the day an item was found: it may be disposed of or donated from `found day + keep days` on
 *   (that day included), never before. Handing it back to its owner is allowed any day while it is stored.
 * - A hand-back needs the receiver's name and a signature (drawn, or the typed name when the receiver cannot sign on a screen).
 */

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + Math.trunc(days));
  return date.toISOString().slice(0, 10);
}

/** The first day a found item may go (disposed of or donated). */
export function keepUntil(foundDay: string, keepDays: number): string {
  return addDays(foundDay, Math.max(0, Math.trunc(keepDays)));
}

/** Whether an item found on `foundDay`, kept `keepDays`, may be disposed of or donated on `today`. */
export function mayLetGo(keepUntilDay: string, today: string): boolean {
  return today >= keepUntilDay;
}

/** Whole days until it may go (0 or less: it may go now). */
export function daysToKeep(keepUntilDay: string, today: string): number {
  return Math.round((Date.parse(`${keepUntilDay}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

export type LostItemStatus = "stored" | "returned" | "disposed" | "donated";

export function itemMoves(status: LostItemStatus, keepUntilDay: string, today: string): { move: boolean; giveBack: boolean; letGo: boolean } {
  const stored = status === "stored";
  return { move: stored, giveBack: stored, letGo: stored && mayLetGo(keepUntilDay, today) };
}

export interface SignatureInput {
  signerName?: string | null;
  png?: string | null;
  typed?: boolean;
}

/** The problems of a hand-back's signature, by field. */
export function signatureProblems(input: SignatureInput | null | undefined): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const name = (input?.signerName ?? "").trim();
  if (!name) errors["signature.signerName"] = ["The receiver's name"];
  else if (name.length > 160) errors["signature.signerName"] = ["At most 160 characters"];
  const png = (input?.png ?? "").trim();
  if (!png && input?.typed !== true) errors["signature.png"] = ["The receiver signs, or their typed name stands for it"];
  if (png && (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(png) || png.length > 200_000)) errors["signature.png"] = ["A signature drawn on the screen (PNG)"];
  return errors;
}

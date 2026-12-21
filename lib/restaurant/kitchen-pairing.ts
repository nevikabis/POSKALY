/**
 * The pairing code of a kitchen screen as a person types it (RST13, RG-11, D-371), pure and client-safe: the server's
 * (lib/kiosk/pairing.ts, `server-only`) makes eight letters and digits without the look-alikes (no I, O, 0 or 1) and
 * reads a typed code by dropping everything else and upper-casing it. The screen says "a pairing code is 8 letters and
 * digits" before it asks the server; the server still decides.
 *
 * Posmic keeps a device token for the screen in the browser (`lib/restaurant/paired-screens.ts`); this app keeps it in an
 * httpOnly cookie the server sets (kitchen-screens.ts), so nothing of the pairing lives here beyond the code.
 */

export const PAIRING_CODE_LENGTH = 8;

/** A code as typed: upper case, spaces and dashes dropped. */
export function normalizePairingCode(typed: string): string {
  return typed.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function isPairingCode(code: string): boolean {
  return /^[A-HJ-NP-Z2-9]{8}$/.test(code);
}

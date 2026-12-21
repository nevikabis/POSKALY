import { normalizeSerial, type SerialEntry } from "@/lib/inventory/serial-rules";

/**
 * BT T1 Electronics (D-769): an IMEI's own check, pure and client-safe (the receiving screens check as they are scanned,
 * the server again when the receipt is saved).
 *
 * An IMEI is 15 digits, the last one the Luhn check digit of the first 14 (3GPP TS 23.003). The printed forms
 * "35-209900-176148-1" and "35 209900 176148 1" are the same number: spaces and hyphens fall away as every serial's do
 * (`normalizeSerial`). The IMEISV (16 digits, no check digit) is a software version, not a unit's identity: refused.
 *
 * A device profile says how many IMEIs one unit carries (`imeiSlots`): 0, none checked (a laptop's serial is anything);
 * 1, the unit's serial must be an IMEI; 2 (a dual-SIM phone), both the serial and the second number must be, and differ.
 * No registry or manufacturer lookup: that is a separate integration.
 */

export const IMEI_LENGTH = 15;

/** The Luhn check digit of a run of digits (the digit that would follow them). */
export function luhnCheckDigit(digits: string): number {
  let sum = 0;
  for (let index = 0; index < digits.length; index += 1) {
    // From the right of the body, every second digit (the first one next to the check digit) is doubled.
    let digit = Number(digits[digits.length - 1 - index]);
    if (index % 2 === 0) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return (10 - (sum % 10)) % 10;
}

/** The reason a value is not an IMEI; null when it is one. */
export function imeiProblem(value: unknown): string | null {
  const imei = normalizeSerial(value);
  if (!imei) return "Scan the IMEI";
  if (!/^\d+$/.test(imei)) return `IMEI ${imei} has letters in it: an IMEI is 15 digits`;
  if (imei.length !== IMEI_LENGTH) return `IMEI ${imei} has ${imei.length} digits, not 15`;
  if (luhnCheckDigit(imei.slice(0, 14)) !== Number(imei[14])) return `IMEI ${imei}'s check digit is wrong: check the number`;
  return null;
}

export function isValidImei(value: unknown): boolean {
  return imeiProblem(value) === null;
}

/**
 * The reason a unit's numbers do not fit its device profile; null when they do. `slots` 0 checks nothing. An entry is the
 * receiving line's (serial = IMEI 1, serial2 = IMEI 2).
 */
export function deviceEntryProblem(entry: SerialEntry, slots: number): string | null {
  if (!slots) return null;
  const first = imeiProblem(entry.serial);
  if (first) return first;
  if (slots === 1) return null;
  if (!entry.serial2) return `IMEI ${entry.serial} is a dual-SIM phone: scan its second IMEI too`;
  const second = imeiProblem(entry.serial2);
  if (second) return second;
  if (entry.serial2 === entry.serial) return `IMEI ${entry.serial} is named twice: a dual-SIM phone has two different IMEIs`;
  return null;
}

/** The first unit of a line whose numbers do not fit; null when all do. */
export function deviceEntriesProblem(entries: readonly SerialEntry[], slots: number): string | null {
  for (const entry of entries) {
    const problem = deviceEntryProblem(entry, slots);
    if (problem) return problem;
  }
  return null;
}

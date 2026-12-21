import { normalizeSerial, type SerialEntry } from "@/lib/inventory/serial-rules";

/**
 * How the serial screens (X2-B) take serial numbers in, pure: a scanner's
 * code, a pasted list or a CSV file become units, a phone's second IMEI
 * pairs with its first, and a number named twice is caught before the
 * server sees it. The server judges again (lib/inventory/serial-rules.ts).
 *
 * Client-safe.
 */

/** A first cell that names a column, not a unit ("Serial", "IMEI 1", "S/N"). */
const HEADER = /^(serial|imei|s\/?n|sn)\b/i;

/**
 * The units in a pasted list or a CSV file: one per line, the serial first
 * and a dual-SIM phone's second IMEI in the next cell (comma, semicolon or
 * tab). A header line and empty lines are left out.
 */
export function parseSerialText(text: string): SerialEntry[] {
  const entries: SerialEntry[] = [];
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const cells = raw.split(/[,;\t]/).map((cell) => cell.trim().replace(/^"(.*)"$/, "$1"));
    if (index === 0 && HEADER.test(cells[0] ?? "")) continue;
    const serial = normalizeSerial(cells[0]);
    if (!serial) continue;
    const serial2 = normalizeSerial(cells[1]);
    entries.push({ serial, serial2: serial2 || null });
  }
  return entries;
}

/** Every number the units carry, first and second IMEI alike. */
export function serialNumbersOf(entries: readonly SerialEntry[]): Set<string> {
  return new Set(entries.flatMap((entry) => [entry.serial, entry.serial2 ?? ""]).filter(Boolean));
}

/**
 * `incoming` added to `current`: a number already there (or twice in
 * `incoming`) is left out and named in `repeated`, and nothing goes past
 * `limit` units (the rest are named in `over`).
 */
export function addSerialEntries(
  current: readonly SerialEntry[],
  incoming: readonly SerialEntry[],
  limit = Number.POSITIVE_INFINITY,
): { entries: SerialEntry[]; repeated: string[]; over: string[] } {
  const seen = serialNumbersOf(current);
  const entries = [...current];
  const repeated: string[] = [];
  const over: string[] = [];
  for (const entry of incoming) {
    const numbers = [entry.serial, entry.serial2 ?? ""].filter(Boolean);
    const twice = numbers.find((value) => seen.has(value));
    if (twice) {
      repeated.push(twice);
      continue;
    }
    if (entries.length >= limit) {
      over.push(entry.serial);
      continue;
    }
    for (const value of numbers) seen.add(value);
    entries.push({ serial: entry.serial, serial2: entry.serial2 ?? null });
  }
  return { entries, repeated, over };
}

/**
 * A scanner's code for a dual-SIM phone: the first scan is a unit's serial,
 * the next its second IMEI. `pending` is the first one waiting for its pair.
 */
export function pairScannedImei(pending: string | null, code: string): { pending: string | null; entry: SerialEntry | null } {
  const value = normalizeSerial(code);
  if (!value) return { pending, entry: null };
  if (pending === null) return { pending: value, entry: null };
  if (pending === value) return { pending, entry: null };
  return { pending: null, entry: { serial: pending, serial2: value } };
}

/** What a request's line carries: a bare serial, or the serial with its second IMEI. */
export function serialEntriesPayload(entries: readonly SerialEntry[]): Array<string | { serial: string; serial2: string }> {
  return entries.map((entry) => (entry.serial2 ? { serial: entry.serial, serial2: entry.serial2 } : entry.serial));
}

/**
 * Which listed unit a scanned code names (either IMEI of a phone), as the
 * number the server knows it by; null when none on the list has it.
 */
export function listedSerialOf(list: ReadonlyArray<{ serial: string; serial2?: string | null }>, code: string): string | null {
  const value = normalizeSerial(code);
  if (!value) return null;
  return list.find((unit) => unit.serial === value || unit.serial2 === value)?.serial ?? null;
}

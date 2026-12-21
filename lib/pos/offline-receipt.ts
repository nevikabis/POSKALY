/**
 * Receipt numbering for a sale taken while the connection was down
 * (main-app's lib/pos/offline-receipt.ts).
 *
 * The real number is given by the server, which needs the database to keep
 * the sequence; an offline sale has none yet but a customer standing at the
 * counter waiting for a receipt they will bring back for a return. Hence a
 * provisional number, printed now and stored on the sale at sync time
 * alongside the real one (`Sale.localReceiptNumber`). The terminal prefix is
 * what keeps two tills from both printing `0007`.
 */

const TERMINAL_ID_KEY = "pos:terminal-id";
const SEQUENCE_KEY_PREFIX = "pos:offline-receipt-seq";
const TERMINAL_ID_LENGTH = 6;

function hasStorage(): boolean {
  return typeof window !== "undefined" && Boolean(window.localStorage);
}

/**
 * A stable per-browser terminal id, created on first use; random on purpose.
 * Six hex characters (16.7 million): with four, two of a business's devices
 * shared an id about once in a hundred by the 36th device, and each cleared
 * browser takes a new one (RV-REL-A #16). An id a device already has is kept.
 */
export function getTerminalId(): string {
  if (!hasStorage()) return "T0";
  const existing = window.localStorage.getItem(TERMINAL_ID_KEY);
  if (existing) return existing;
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().replace(/-/g, "").slice(0, TERMINAL_ID_LENGTH)
      : Math.random().toString(16).slice(2, 2 + TERMINAL_ID_LENGTH).padEnd(TERMINAL_ID_LENGTH, "0");
  const id = `T${random.toUpperCase()}`;
  window.localStorage.setItem(TERMINAL_ID_KEY, id);
  return id;
}

/**
 * The next provisional receipt number for this terminal. One sequence per
 * device, whatever register it stands at: the number printed carries only the
 * terminal's id, and a device moved to another counter mid-outage printed
 * `T276E-0001` twice (Q1). `_scope` is kept for the callers; a sequence a
 * device kept per register before is carried on from its highest value.
 */
export function nextLocalReceiptNumber(_scope: string): string {
  const terminal = getTerminalId();
  if (!hasStorage()) return `${terminal}-0001`;
  const read = (key: string) => {
    const value = Number.parseInt(window.localStorage.getItem(key) || "0", 10);
    return Number.isFinite(value) && value > 0 ? value : 0;
  };
  let current = read(SEQUENCE_KEY_PREFIX);
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (key?.startsWith(`${SEQUENCE_KEY_PREFIX}:`)) current = Math.max(current, read(key));
  }
  const next = current + 1;
  window.localStorage.setItem(SEQUENCE_KEY_PREFIX, String(next));
  return `${terminal}-${String(next).padStart(4, "0")}`;
}

/** A client-side idempotency key: a UUID, or a stamp where the API is missing. */
export function newClientRequestId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `pos_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

/**
 * Which register THIS device stands at (main-app's register-location.ts,
 * re-homed on M2's Register: a device picks a branch and a register from
 * `GET /api/pos/registers` and keeps the pick here).
 *
 * Scoped to the browser, not to the account: a register is a physical
 * thing, and a cashier covering two tills must not drag the pick between
 * them. The stored id is a HINT, never an authority: every request carrying
 * it is re-resolved on the server against the operator's own scope
 * (`loadTillRegister`), so a hand-edited value can only be refused.
 */
const STORAGE_KEY = "pos:register-id";
const RECENTS_KEY = "pos:register:recent";
const RECENT_LIMIT = 3;

function isBrowser(): boolean {
  return typeof window !== "undefined" && !!window.localStorage;
}

/** The register this device last stood at, or null if never asked. */
export function readDeviceRegister(): string | null {
  if (!isBrowser()) return null;
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function writeDeviceRegister(registerId: string): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, registerId);
  } catch {
    // Storage full or blocked: the pick applies for this session only.
  }
}

export function clearDeviceRegister(): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // nothing to clear
  }
}

/** The registers this device has stood at, most recent first. */
export function readRecentRegisters(): string[] {
  if (!isBrowser()) return [];
  try {
    const raw = window.localStorage.getItem(RECENTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string" && id.length > 0).slice(0, RECENT_LIMIT) : [];
  } catch {
    return [];
  }
}

export function pushRecentRegister(registerId: string): void {
  if (!isBrowser() || !registerId) return;
  try {
    const next = [registerId, ...readRecentRegisters().filter((id) => id !== registerId)].slice(0, RECENT_LIMIT);
    window.localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch {
    // history is a convenience
  }
}

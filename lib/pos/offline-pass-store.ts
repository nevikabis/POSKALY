/**
 * The newest offline pass this device was handed for a register
 * (lib/pos/offline-pass.ts): with the offline snapshot, and whenever the
 * person at the till changes. A sale queued offline carries it, and the
 * server treats the sale as offline only when the pass is its own.
 *
 * Kept in localStorage so a till reloaded while offline still has it. The
 * pass is the server's signed statement, so a hand-edited value can only be
 * refused, never believed.
 */
const KEY_PREFIX = "pos:offline-pass";

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** When the server issued `pass` (its body says; the signature is the server's to check), or 0. */
function issuedAtOf(pass: string | null | undefined): number {
  const body = pass?.split(".")[1];
  if (!body) return 0;
  try {
    const decoded = JSON.parse(atob(body.replace(/-/g, "+").replace(/_/g, "/"))) as { i?: unknown };
    return typeof decoded.i === "number" && Number.isFinite(decoded.i) ? decoded.i : 0;
  } catch {
    return 0;
  }
}

/**
 * Keeps `pass` when it is newer than the one held: the snapshot and the operator answers each bring one,
 * in whatever order they land, and the server believes a queued sale only under the newest it issued.
 * Nothing to keep, or no storage: no change.
 */
export function rememberOfflinePass(registerId: string | null | undefined, pass: unknown): void {
  if (!registerId || typeof pass !== "string" || !pass) return;
  try {
    const key = `${KEY_PREFIX}:${registerId}`;
    if (issuedAtOf(pass) < issuedAtOf(storage()?.getItem(key))) return;
    storage()?.setItem(key, pass);
  } catch {
    // Storage full or blocked: the queued sale goes without, and the server checks it as an online sale.
  }
}

/** The register's newest pass on this device, or null. */
export function readOfflinePassFor(registerId: string | null | undefined): string | null {
  if (!registerId) return null;
  try {
    return storage()?.getItem(`${KEY_PREFIX}:${registerId}`) ?? null;
  } catch {
    return null;
  }
}

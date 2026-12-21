import "server-only";


/**
 * BT port stubs for posmic modules a later wave ports, or none does (docs/CLOUD_PORT.md, Stubs). Each answers as if its
 * module had nothing yet; the wave that ports the module replaces the import and deletes the stub.
 */


// ── BT port wave 2: posmic franchise (no wave: one shop, no head office) ──
// Wave 3 replaced `placeTradeList`, `contractPricingFor`, `assertDocumentMoq` and `assertCreditHold` with the real modules.

/** posmic franchise field locks: Posify is one shop with no head office, so no field is locked. */
export async function assertFieldsUnlocked(_keys: readonly string[], _userId: string | null | undefined): Promise<void> {}
export async function assertPriceEditAllowed(_key: string, _userId: string | null | undefined): Promise<void> {}


// ── BT port wave 3: stubs for posmic rentals (a later wave), used by the digital sweep ──

/** posmic rentals/rental-sweep `runDueRentalWork`: no rentals yet, nothing is due. */
export async function runDueRentalWork(_now?: Date): Promise<void> {}

/** posmic rentals/rental-postings `postUnpostedRentalLines`: no rental ledger yet, nothing to post. */
export async function postUnpostedRentalLines(_limit?: number, _now?: Date): Promise<number> {
  return 0;
}

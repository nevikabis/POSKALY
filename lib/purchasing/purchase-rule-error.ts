/**
 * A purchasing rule said no. The rules are client-safe and know nothing of
 * HTTP; the services turn this into a 400 on `field` (lib/purchasing/
 * purchasing-errors.ts), the screens show `message` as it is.
 */
export class PurchaseRuleError extends Error {
  constructor(
    message: string,
    /** The input path the problem is about: `lines.2.quantity`, `allocations`. */
    readonly field: string = "_",
  ) {
    super(message);
    this.name = "PurchaseRuleError";
  }
}

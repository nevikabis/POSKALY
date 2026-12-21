/** Kiosk receipt/barcode numbers are routed to the staff kiosk queue, not product lookup. */
export function isKioskOrderNumber(value: string): boolean {
  return /^KIO-[A-Z0-9][A-Z0-9-]*$/i.test(String(value ?? "").trim());
}

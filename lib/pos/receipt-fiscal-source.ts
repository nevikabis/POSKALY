/**
 * BT port wave 8: posmic's receipt e-invoicing source (EF-B). Posify registers no receipts with a tax authority, so a
 * receipt prints as it is: no fiscal source, nothing to wait for, nothing refused.
 */
export const REGISTERING_MESSAGE = "Registering…";

export function fiscalSourceOfSale(_sale: unknown, _options: { wait?: boolean } = {}): undefined {
  return undefined;
}

export function fiscalNotIssuedMessage(_caught: unknown): string | null {
  return null;
}

export async function withReceiptFiscal<T>(receipt: T, _options?: unknown): Promise<T> {
  return receipt;
}

/** BT port wave 8: posmic's Bluetooth receipt printers (BT D-661). Not in Posify: no printer is a Bluetooth one. */
export function isBluetoothPrinterName(_name: string | null | undefined): boolean {
  return false;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function onBluetoothPrinter(_run: (bluetooth: any) => unknown): Promise<{ ok: boolean }> {
  return { ok: false };
}

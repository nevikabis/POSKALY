/** BT port wave 8: posmic's desktop app bridge. Posify has no desktop app: printing goes through the browser or QZ Tray. */
export function isDesktopApp(): boolean {
  return false;
}

export async function printHtmlViaDesktop(_html: string, _options?: unknown): Promise<boolean> {
  return false;
}

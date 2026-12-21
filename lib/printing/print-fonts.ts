/**
 * BT port wave 8: posmic inlines its Ethiopic face into the till's HTML papers (AM, D-392). Posify's papers use the
 * system fonts, so a paper is printed as it is.
 */
export const PRINT_FONT_TIMEOUT_MS = 4000;

export async function withPrintFonts(html: string, _options: { origin?: string; timeoutMs?: number } = {}): Promise<string> {
  return html;
}

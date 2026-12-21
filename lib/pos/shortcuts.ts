/**
 * The till's keyboard shortcuts: the one list the hotkey handlers match
 * against and the shortcuts dialog prints, so the two never drift. Esc is
 * listed for the cashier but bound by each dialog itself.
 *
 * No bare letters or digits: a hardware scanner types those from anywhere on
 * the page. No F1, F5, F6, F10, F11 or F12 either: the browser keeps them.
 */
export type POSShortcutGroup = "sale" | "cart" | "find" | "till" | "general";

export const POS_SHORTCUTS = [
  { id: "customer", group: "sale", key: "F2" },
  { id: "discount", group: "sale", key: "F3" },
  { id: "hold", group: "sale", key: "F4" },
  { id: "checkout", group: "sale", key: "F9" },
  { id: "removeLast", group: "cart", key: "Delete" },
  { id: "moreLast", group: "cart", key: "+" },
  { id: "lessLast", group: "cart", key: "-" },
  { id: "quantity", group: "cart", key: "q", alt: true },
  { id: "search", group: "find", key: "/" },
  { id: "scan", group: "find", key: "F8" },
  { id: "calculator", group: "find", key: "c", alt: true },
  { id: "drawer", group: "till", key: "r", alt: true },
  { id: "sales", group: "till", key: "s", alt: true },
  { id: "close", group: "general", key: "Escape" },
  { id: "help", group: "general", key: "?" },
] as const satisfies ReadonlyArray<{ id: string; group: POSShortcutGroup; key: string; alt?: boolean }>;

export type POSShortcut = (typeof POS_SHORTCUTS)[number];
export type POSShortcutId = POSShortcut["id"];

export const POS_SHORTCUT_GROUPS: readonly POSShortcutGroup[] = ["sale", "cart", "find", "till", "general"];

const BY_ID = new Map<POSShortcutId, POSShortcut>(POS_SHORTCUTS.map((shortcut) => [shortcut.id, shortcut]));

const KEY_LABELS: Record<string, string> = { Escape: "Esc", Delete: "Del", "-": "−" };

/** The keys to print for a shortcut, one chip each: `["Alt", "C"]`, `["Esc"]`. */
export function shortcutKeys(shortcut: POSShortcut): string[] {
  const key = KEY_LABELS[shortcut.key] ?? (shortcut.key.length === 1 ? shortcut.key.toUpperCase() : shortcut.key);
  return "alt" in shortcut && shortcut.alt ? ["Alt", key] : [key];
}

/**
 * Whether a keydown is the given shortcut. Ctrl and Cmd never match, so the
 * browser's own Ctrl+F4 and AltGr (Ctrl+Alt) characters pass through; Shift
 * is ignored because "?" and "+" need it on most layouts. With Alt the key's
 * place counts as well as its character: Option+R types "®" on a Mac.
 */
export function isPOSShortcut(event: Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey"> & { code?: string }, id: POSShortcutId): boolean {
  const shortcut = BY_ID.get(id);
  if (!shortcut || event.ctrlKey || event.metaKey) return false;
  const alt = "alt" in shortcut && shortcut.alt;
  if (event.altKey !== alt) return false;
  if (event.key.toLowerCase() === shortcut.key.toLowerCase()) return true;
  return alt && shortcut.key.length === 1 && event.code === `Key${shortcut.key.toUpperCase()}`;
}

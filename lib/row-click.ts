/**
 * TABLES (owner, 26 Nov): a whole table row that opens its record. The row takes the click, but not one meant for
 * something inside it: a checkbox, a menu, a button, a link, a field. Shared by the kit's DataTable and the console's
 * RowsTable, so both rows answer the same way.
 */

/** What inside a row keeps its own click: the row does not open when one of these (or a child of one) is clicked. */
export const ROW_CLICK_IGNORE =
  'a[href],button,input,select,textarea,label,summary,[contenteditable="true"],[role="button"],[role="checkbox"],[role="switch"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="option"],[role="combobox"],[role="link"],[role="tab"],[data-row-click="ignore"]';

interface RowEventLike {
  target: EventTarget | null;
  currentTarget: EventTarget | null;
}

/**
 * Whether a click (or a key) reaching `row` was meant for the row itself. False for a click on an interactive part of
 * the row, for one that bubbled from outside the row's own markup (a menu opened from the row is portalled elsewhere
 * in the page, but React still bubbles its clicks through the row), and while text in the row is being selected.
 */
export function isRowOwnClick(event: RowEventLike, row: Element | null = event.currentTarget as Element | null): boolean {
  const target = event.target;
  if (!row || !(target instanceof Element)) return false;
  if (!row.contains(target)) return false;
  const hit = target.closest(ROW_CLICK_IGNORE);
  if (hit && hit !== row && row.contains(hit)) return false;
  if (typeof window !== "undefined" && typeof window.getSelection === "function") {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.anchorNode && row.contains(selection.anchorNode)) return false;
  }
  return true;
}

/** A click that asks for a new tab or window: ctrl (Windows, Linux), cmd (macOS), shift, or the middle button. */
export function wantsNewTab(event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; button?: number }): boolean {
  return event.ctrlKey || event.metaKey || event.shiftKey || event.button === 1;
}

/** Opens an address in a new tab, as a link's ctrl-click would. */
export function openInNewTab(href: string): void {
  window.open(href, "_blank", "noopener");
}

/** The nearest ancestor of `element` that scrolls up and down on its own (a menu's list), if any. */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowY } = window.getComputedStyle(parent);
    if ((overflowY === "auto" || overflowY === "scroll") && parent.scrollHeight > parent.clientHeight) return parent;
  }
  return null;
}

/**
 * Brings `element` into view inside the menu that holds it, moving that menu's own scroll and nothing else (the page, a
 * dialog behind it): `scrollIntoView` moves every scrollable ancestor. The same as `block: "nearest"`: no move when it is
 * already in view, the least move when it is not. `margin` keeps it clear of a sticky header above it.
 */
export function scrollInMenu(element: HTMLElement | null | undefined, margin = 0): void {
  if (!element) return;
  const scroller = scrollerOf(element);
  if (!scroller) return;
  const box = scroller.getBoundingClientRect();
  const row = element.getBoundingClientRect();
  if (row.top < box.top + margin) scroller.scrollTop -= box.top + margin - row.top;
  else if (row.bottom > box.bottom) scroller.scrollTop += row.bottom - box.bottom;
}

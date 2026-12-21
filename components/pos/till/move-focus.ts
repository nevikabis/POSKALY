import type { KeyboardEvent } from "react";

const KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];

/**
 * Arrow keys move between the product cards or rows of a grid (the roving focus of COUNTER-2 §7): left and right step one,
 * up and down jump a row (the cards that share the first card's top), Home and End the first and the last. Enter and Space press
 * the focused one natively. A card that cannot be taken (`aria-disabled`, `disabled`) is stepped over. Put it on the grid's
 * `onKeyDown`; `selector` finds the cards.
 */
export function moveFocusBetweenCards(event: KeyboardEvent<HTMLElement>, selector = "[data-product-card] > button, [data-product-row] > button"): void {
  if (!KEYS.includes(event.key)) return;
  const cards = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(selector));
  const at = cards.findIndex((card) => card === document.activeElement);
  if (at < 0 || cards.length === 0) return;
  const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
  const top = cards[0]!.offsetTop;
  const columns = Math.max(1, cards.filter((card) => card.offsetTop === top).length);
  const step = event.key === "ArrowRight" ? (rtl ? -1 : 1) : event.key === "ArrowLeft" ? (rtl ? 1 : -1) : event.key === "ArrowDown" ? columns : event.key === "ArrowUp" ? -columns : 0;
  const direction = event.key === "End" ? -1 : step === 0 ? 1 : Math.sign(step);
  let next = event.key === "Home" ? 0 : event.key === "End" ? cards.length - 1 : at + step;
  const closed = (card: HTMLButtonElement) => card.disabled || card.getAttribute("aria-disabled") === "true";
  while (next >= 0 && next < cards.length && closed(cards[next]!)) next += direction;
  if (next < 0 || next >= cards.length) return;
  event.preventDefault();
  cards[next]!.focus();
}

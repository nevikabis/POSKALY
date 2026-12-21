"use client";

import { useCallback, useEffect, useRef } from "react";
import { focusOutsideDialogs } from "@/hooks/use-return-focus";

/**
 * W4.4 (D-269): the focus of a modal the till draws itself (a `role="dialog" aria-modal="true"` over a page, not a Radix
 * dialog, which does all of this). Handed to the modal's root as its `ref`, it
 * - moves focus into the modal when it opens (the first field or button, unless focus is in it already, as an
 *   autofocused field leaves it);
 * - keeps Tab and Shift+Tab inside it, so the page behind it is not reachable by keyboard;
 * - gives focus back to what held it before, when the modal closes;
 * - closes on Escape when it is handed what closes it (`onEscape`): a modal that holds back (a shift gate, an approval
 *   being asked) is handed nothing.
 */

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableIn(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) => element.getClientRects().length > 0 || element === document.activeElement);
}

export function useModalFocus<T extends HTMLElement>(onEscape?: () => void): (node: T | null) => void {
  const held = useRef<{ release: () => void; previous: HTMLElement | null } | null>(null);
  const escape = useRef(onEscape);
  useEffect(() => {
    escape.current = onEscape;
  });
  return useCallback((node: T | null) => {
    const last = held.current;
    if (last) {
      last.release();
      held.current = null;
      if (last.previous?.isConnected) last.previous.focus({ preventScroll: true });
    }
    if (!node) return;
    // Not `document.activeElement`: a field inside that is `autoFocus`ed has taken focus by the time this ref is set.
    const previous = focusOutsideDialogs() ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    // Escape is read on the document, before anything inside the modal can take it: it closes the modal while focus is in
    // it, and not while a menu drawn outside it (a Select's list) holds focus.
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !escape.current || !node.contains(document.activeElement)) return;
      event.preventDefault();
      event.stopPropagation();
      escape.current();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const items = focusableIn(node);
      const first = items[0];
      const end = items[items.length - 1];
      if (!first || !end) {
        event.preventDefault();
        node.focus();
        return;
      }
      const active = document.activeElement;
      if (!node.contains(active)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        end.focus();
      } else if (!event.shiftKey && active === end) {
        event.preventDefault();
        first.focus();
      }
    };
    node.addEventListener("keydown", onKeyDown);
    document.addEventListener("keydown", onEscape, true);
    if (!node.hasAttribute("tabindex")) node.tabIndex = -1;
    if (!node.contains(document.activeElement)) (focusableIn(node)[0] ?? node).focus({ preventScroll: true });
    held.current = {
      release: () => {
        node.removeEventListener("keydown", onKeyDown);
        document.removeEventListener("keydown", onEscape, true);
      },
      previous,
    };
  }, []);
}

"use client";

/**
 * W4.4 (D-269): where focus goes when a Radix dialog, alert dialog, sheet or popover closes. Radix hands it back to the
 * content's Trigger and to nothing else, so one opened from state (most of this app's: `open={…}` and a button's
 * `onClick`, or a shortcut key, no `Trigger`) dropped focus on the page's body and a keyboard user began again from the
 * top. The element that held focus outside gets it back, as the Trigger would have.
 *
 * It is not read when the content opens: Radix skips its open-focus event when a field inside takes focus as it is drawn
 * (`autoFocus`), which is most of the till's. A listener keeps the last element focused outside any dialog, popover or
 * menu (`trackFocus`, started by the root layout through ToastProvider, and again here, so a kit test needs no layout).
 *
 *   const focus = useReturnFocus(props);
 *   <DialogPrimitive.Content {...props} onOpenAutoFocus={focus.onOpenAutoFocus} onCloseAutoFocus={focus.onCloseAutoFocus} />
 */

const INSIDE = '[role="dialog"], [role="alertdialog"], [role="menu"], [data-radix-popper-content-wrapper]';
let outside: HTMLElement | null = null;
let tracking = false;

/** Starts watching focus (once). */
export function trackFocus() {
  if (tracking || typeof document === "undefined") return;
  tracking = true;
  document.addEventListener(
    "focusin",
    (event) => {
      const target = event.target;
      if (target instanceof HTMLElement && !target.closest(INSIDE)) outside = target;
    },
    true,
  );
}

if (typeof document !== "undefined") trackFocus();

/** The element that held focus last outside any dialog, popover or menu (null before there was one). */
export function focusOutsideDialogs(): HTMLElement | null {
  return outside?.isConnected ? outside : null;
}

interface FocusHandlers {
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
}

export function useReturnFocus({ onOpenAutoFocus, onCloseAutoFocus }: FocusHandlers) {
  trackFocus();
  return {
    onOpenAutoFocus: (event: Event) => onOpenAutoFocus?.(event),
    onCloseAutoFocus: (event: Event) => {
      onCloseAutoFocus?.(event);
      if (event.defaultPrevented) return;
      const back = outside;
      if (back?.isConnected && back !== document.body) {
        event.preventDefault();
        back.focus({ preventScroll: true });
      }
    },
  };
}

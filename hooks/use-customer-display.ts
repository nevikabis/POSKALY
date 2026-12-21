"use client";

import * as React from "react";
import {
  CUSTOMER_DISPLAY_PATH,
  customerDisplayChannelName,
  customerDisplayWindowName,
  isCustomerDisplayMessage,
  type CustomerDisplayMessage,
  type CustomerDisplayView,
} from "@/lib/pos/customer-display";

interface ScreenArea {
  left: number;
  top: number;
  width: number;
  height: number;
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
}

/** The Window Management API (Chromium): the screens of a machine with more than one. */
type WindowWithScreens = Window & {
  getScreenDetails?: () => Promise<{ screens: ScreenArea[]; currentScreen: ScreenArea }>;
};

const screenKey = (area: ScreenArea) => `${area.left},${area.top},${area.width},${area.height}`;

/**
 * With a second screen and the browser's leave to place windows on it (asked
 * once, Chromium only), the display's window goes onto the screen the till is
 * not on and fills it. Anywhere else it stays where it opened, to be dragged across.
 */
async function moveToOtherScreen(popup: Window) {
  const extended = (window.screen as Screen & { isExtended?: boolean }).isExtended;
  const getScreenDetails = (window as WindowWithScreens).getScreenDetails;
  if (extended === false || typeof getScreenDetails !== "function") return;
  try {
    const details = await getScreenDetails.call(window);
    const here = screenKey(details.currentScreen);
    const other = details.screens.find((area) => screenKey(area) !== here);
    if (!other || popup.closed) return;
    popup.moveTo(other.availLeft, other.availTop);
    popup.resizeTo(other.availWidth, other.availHeight);
  } catch {
    // Refused, or the window closed meanwhile: it stays where it opened.
  }
}

/**
 * The till's side of the customer display (lib/pos/customer-display.ts):
 * each new `view` goes out on the register's channel, a display that opens is
 * answered with the sale on it, and the till's window going away blanks it.
 * `open` opens the display's window, or brings it forward; false when the
 * browser blocked the pop-up.
 */
export function useCustomerDisplay(registerId: string, view: CustomerDisplayView, href: (path: string) => string) {
  const channelRef = React.useRef<BroadcastChannel | null>(null);
  const viewRef = React.useRef(view);
  const windowRef = React.useRef<Window | null>(null);

  React.useEffect(() => {
    if (!registerId || typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(customerDisplayChannelName(registerId));
    channelRef.current = channel;
    const post = (message: CustomerDisplayMessage) => {
      try {
        channel.postMessage(message);
      } catch {
        // Closed under us: the next till to open the channel speaks again.
      }
    };
    channel.onmessage = (event: MessageEvent) => {
      if (isCustomerDisplayMessage(event.data) && event.data.type === "hello") post({ type: "view", view: viewRef.current });
    };
    post({ type: "view", view: viewRef.current });
    const bye = () => post({ type: "bye" });
    // Back from the browser's page cache: the display was blanked when the till left.
    const back = (event: PageTransitionEvent) => {
      if (event.persisted) post({ type: "view", view: viewRef.current });
    };
    window.addEventListener("pagehide", bye);
    window.addEventListener("pageshow", back);
    return () => {
      window.removeEventListener("pagehide", bye);
      window.removeEventListener("pageshow", back);
      bye();
      channel.close();
      channelRef.current = null;
    };
  }, [registerId]);

  React.useEffect(() => {
    viewRef.current = view;
    try {
      channelRef.current?.postMessage({ type: "view", view } satisfies CustomerDisplayMessage);
    } catch {
      // As above.
    }
  }, [view]);

  const open = React.useCallback((): boolean => {
    const existing = windowRef.current;
    if (existing && !existing.closed) {
      existing.focus();
      return true;
    }
    const url = href(`${CUSTOMER_DISPLAY_PATH}?register=${encodeURIComponent(registerId)}`);
    const popup = window.open(url, customerDisplayWindowName(registerId), "popup,width=1024,height=768");
    if (!popup) return false;
    windowRef.current = popup;
    void moveToOtherScreen(popup);
    return true;
  }, [href, registerId]);

  return { open };
}

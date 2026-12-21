/**
 * CG-36 (D-467): a restaurant screen's browser notification while the screen is in the background (a kitchen display
 * in a tab behind another, a tablet's browser behind another app), when the person switched them on for that screen
 * and the browser allows them. Client code only. A screen in front shows and chimes instead: no notification then.
 */

export type NoticePermission = "unsupported" | "default" | "granted" | "denied";

function notifications(): typeof Notification | null {
  return typeof window !== "undefined" && "Notification" in window ? window.Notification : null;
}

/** Where the browser stands on this site's notifications. */
export function noticePermission(): NoticePermission {
  const api = notifications();
  return api ? (api.permission as NoticePermission) : "unsupported";
}

/** Asks the browser (it asks the person once; later it answers what they chose). */
export async function askNoticePermission(): Promise<NoticePermission> {
  const api = notifications();
  if (!api) return "unsupported";
  if (api.permission !== "default") return api.permission as NoticePermission;
  try {
    return (await api.requestPermission()) as NoticePermission;
  } catch {
    return noticePermission();
  }
}

/**
 * Shows a notification when the page is hidden and the browser allows it; `tag` replaces an earlier one of the same
 * tag. A browser that only notifies through a service worker (Chrome on Android) is reached through the page's.
 */
export function showBackgroundNotice(title: string, body: string, tag: string): void {
  const api = notifications();
  if (!api || api.permission !== "granted" || typeof document === "undefined" || document.visibilityState !== "hidden") return;
  try {
    new api(title, { body, tag });
  } catch {
    void navigator.serviceWorker?.getRegistration?.().then((registration) => registration?.showNotification(title, { body, tag })).catch(() => undefined);
  }
}

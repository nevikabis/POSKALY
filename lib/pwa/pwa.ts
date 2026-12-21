/**
 * The service worker's names, shared with public/sw.js by hand (the worker is
 * a static file and cannot import this). Keep the two in step.
 */
const PWA_CACHE_PREFIX = "posify-pwa-";
export const SERVICE_WORKER_PATH = "/sw.js";

export function isAppCacheKey(key: string) {
  return key.startsWith(PWA_CACHE_PREFIX);
}

/** Registered in production, and in development only when asked for (offline tests). */
export function shouldEnableServiceWorker() {
  return process.env.NODE_ENV === "production" || process.env.NEXT_PUBLIC_ENABLE_PWA_IN_DEV === "true";
}

/** The message the till posts so the worker stores its document and assets (public/sw.js `warmPosShell`). */
export const WARM_POS_SHELL_MESSAGE = { source: "posify", type: "warm-pos-shell" } as const;

/**
 * Asks the service worker to store this till's document and every build asset
 * it names, for a reload with the network down. Called once the till has
 * reached the server; on a first visit, once the worker takes control. A page
 * no worker will control (development) posts nothing.
 */
export function warmPosShell(pathname: string): void {
  if (typeof navigator === "undefined" || !navigator.serviceWorker) return;
  const post = () => navigator.serviceWorker.controller?.postMessage({ ...WARM_POS_SHELL_MESSAGE, pathname });
  if (navigator.serviceWorker.controller) post();
  // The first visit: the worker takes over a moment after the page loaded.
  else navigator.serviceWorker.addEventListener("controllerchange", post, { once: true });
}

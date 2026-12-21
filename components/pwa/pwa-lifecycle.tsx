"use client";

import { useEffect } from "react";
import { isAppCacheKey, SERVICE_WORKER_PATH, shouldEnableServiceWorker } from "@/lib/pwa/pwa";

/**
 * Registers the service worker (public/sw.js) once per document, from the
 * root layout — ported from main-app's pwa-lifecycle. The worker keeps the
 * build's static assets and the till's own document, so `/pos` opens with
 * the connection down (lib/pos/offline-session.ts bounds how long). Where
 * the worker is switched off, an earlier registration and its caches are
 * removed, so a development machine never serves yesterday's build.
 */
function canUseServiceWorker() {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return false;
  const { protocol, hostname } = window.location;
  return protocol === "https:" || hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

function isAppRegistration(registration: ServiceWorkerRegistration) {
  const rootScope = new URL("/", window.location.href).href;
  return (
    registration.scope === rootScope &&
    [registration.active, registration.waiting, registration.installing].some((worker) => worker?.scriptURL.endsWith(SERVICE_WORKER_PATH))
  );
}

async function unregisterAppServiceWorkers() {
  const registrations = await navigator.serviceWorker.getRegistrations();
  await Promise.all(registrations.filter(isAppRegistration).map((registration) => registration.unregister()));
}

async function clearAppCaches() {
  if (!("caches" in window)) return;
  const keys = await caches.keys();
  await Promise.all(keys.filter(isAppCacheKey).map((key) => caches.delete(key)));
}

export function PwaLifecycle() {
  useEffect(() => {
    if (!canUseServiceWorker()) return;
    if (!shouldEnableServiceWorker()) {
      void Promise.all([unregisterAppServiceWorkers(), clearAppCaches()]).catch((error) => {
        console.warn("Service worker cleanup failed:", error);
      });
      return;
    }
    navigator.serviceWorker.register(SERVICE_WORKER_PATH, { scope: "/" }).catch((error) => {
      // Logged in production too: a failed registration is a till that cannot open offline.
      console.warn("Service worker registration failed:", error);
    });
  }, []);
  return null;
}

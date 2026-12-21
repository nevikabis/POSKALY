"use client";

import { useCallback, useEffect, useState } from "react";
import { BellRing } from "@/components/icons/i/bell-ring";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useTranslations } from "next-intl";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { Locale } from "@/config/i18n.config";

type PushStatus = {
  configured: boolean;
  publicKey: string | null;
  activeDevices: number;
  inactiveDevices: number;
};

function supportsBrowserPush(): boolean {
  return typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

function vapidKeyBytes(key: string): ArrayBuffer {
  const padded = `${key}${"=".repeat((4 - (key.length % 4)) % 4)}`.replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(padded);
  return Uint8Array.from(raw, (character) => character.charCodeAt(0)).buffer as ArrayBuffer;
}

async function pushRegistration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration("/");
  if (existing) return existing;
  const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  return registration.active ? registration : await navigator.serviceWorker.ready;
}

/**
 * Personal browser-push switch in the notification drawer. Settings decides
 * which staff events use push; this card decides whether this person receives
 * them in this browser. It never has a customer context.
 */
export function PushToggle({ locale }: { locale: Locale }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const next = await apiClient.get<PushStatus>("/api/push", { query: { _t: Date.now() } });
      setStatus(next);
      if (!supportsBrowserPush()) {
        setSubscribed(false);
        return;
      }
      const registration = await navigator.serviceWorker.getRegistration("/");
      setSubscribed(Boolean(await registration?.pushManager.getSubscription()));
    } catch {
      // The drawer remains fully useful when the optional status check fails.
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const enable = async () => {
    if (!status?.configured || !status.publicKey) {
      toast.error(tSafe("notifications.push.notConfigured", "Browser push is not configured on this server."));
      return;
    }
    if (!supportsBrowserPush()) {
      toast.error(tSafe("notifications.push.unsupported", "This browser does not support push notifications."));
      return;
    }
    setBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        throw new Error(tSafe("notifications.push.permissionDenied", "Notification permission was not granted."));
      }
      const registration = await pushRegistration();
      const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKeyBytes(status.publicKey) }));
      await apiClient.post(
        "/api/push",
        { subscription: subscription.toJSON(), locale },
        { headers: { "Idempotency-Key": `push-register-${crypto.randomUUID()}` } },
      );
      toast.success(tSafe("notifications.push.enabled", "Browser notifications are on for this device."));
      await refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("notifications.push.enableFailed", "Could not turn on browser notifications.")));
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    if (!supportsBrowserPush()) return;
    setBusy(true);
    try {
      const registration = await navigator.serviceWorker.getRegistration("/");
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        await apiClient.request(
          "DELETE",
          "/api/push",
          { endpoint: subscription.endpoint },
          { headers: { "Idempotency-Key": `push-unregister-${crypto.randomUUID()}` } },
        );
        await subscription.unsubscribe();
      }
      toast.success(tSafe("notifications.push.disabled", "Browser notifications are off for this device."));
      await refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("notifications.push.disableFailed", "Could not turn off browser notifications.")));
    } finally {
      setBusy(false);
    }
  };

  if (!status || !supportsBrowserPush()) return null;

  return (
    <div className="border-b border-border/30 px-4 py-3 sm:px-5" data-testid="push-toggle">
      <div className="flex items-center justify-between gap-3 rounded-lg bg-muted/55 px-3 py-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-medium"><BellRing className="h-4 w-4" />{tSafe("notifications.push.title", "Browser notifications")}</div>
          <p className="text-muted-foreground mt-0.5 text-xs">
            {!status.configured
              ? tSafe("notifications.push.notConfigured", "Browser push is not configured on this server.")
              : subscribed
                ? tSafe("notifications.push.onHint", "This browser receives the alerts the business has enabled for push.")
                : tSafe("notifications.push.offHint", "Turn this on only for this browser or device.")}
          </p>
        </div>
        <Button type="button" size="sm" variant={subscribed ? "outline" : "default"} disabled={busy || !status.configured} onClick={() => void (subscribed ? disable() : enable())}>
          {busy ? <Loader2 className="me-1.5 h-3.5 w-3.5 animate-spin" /> : null}
          {subscribed ? tSafe("notifications.push.turnOff", "Turn off") : tSafe("notifications.push.turnOn", "Turn on")}
        </Button>
      </div>
    </div>
  );
}

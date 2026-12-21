"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { MonitorDown } from "@/components/icons/i/monitor-down";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/** Chrome and Edge's install event (not in the DOM's own types). */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const DISMISSED_KEY = "app-install-dismissed-at";
/** A dismissed offer comes back after this long. */
const DISMISS_FOR_MS = 30 * 24 * 60 * 60 * 1000;

function dismissedRecently(): boolean {
  try {
    const at = Number(window.localStorage.getItem(DISMISSED_KEY));
    return Number.isFinite(at) && at > 0 && Date.now() - at < DISMISS_FOR_MS;
  } catch {
    return false;
  }
}

/**
 * "Install the app" in the header (N1): offered only when the browser says
 * the app can be installed (`beforeinstallprompt`, Chrome and Edge, which
 * also need the manifest's icons, i.e. a logo in Settings → General), never
 * once installed or running installed, and not again for a month after
 * "not now". Safari has no such event and installs from its Share menu.
 *
 * Installing changes nothing about notifications: there is no push in v1.
 */
export function InstallAppButton() {
  const tSafe = useFallbackTranslator(useTranslations());
  const [offer, setOffer] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    if (window.matchMedia?.("(display-mode: standalone)").matches) return;
    const onPrompt = (event: Event) => {
      event.preventDefault();
      if (!dismissedRecently()) setOffer(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => setOffer(null);
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (!offer) return null;

  const install = async () => {
    await offer.prompt();
    const choice = await offer.userChoice.catch(() => ({ outcome: "dismissed" as const }));
    if (choice.outcome === "dismissed") {
      try {
        window.localStorage.setItem(DISMISSED_KEY, String(Date.now()));
      } catch {
        // A private window: the offer simply comes back next time.
      }
    }
    setOffer(null);
  };

  const notNow = () => {
    try {
      window.localStorage.setItem(DISMISSED_KEY, String(Date.now()));
    } catch {
      // As above.
    }
    setOffer(null);
  };

  return (
    <div className="hidden items-center sm:flex" data-testid="install-app">
      <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5 rounded-full" onClick={() => void install()}>
        <MonitorDown className="size-4" />
        {tSafe("pwa.install", "Install app")}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-8 rounded-full text-muted-foreground"
        aria-label={tSafe("pwa.notNow", "Not now")}
        title={tSafe("pwa.notNow", "Not now")}
        onClick={notNow}
      >
        <X className="size-3.5" />
      </Button>
    </div>
  );
}

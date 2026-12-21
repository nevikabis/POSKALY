"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "@/hooks/use-locale-navigation";

/** How often an open, visible overview reads its figures again. */
export const LIVE_REFRESH_MS = 60_000;

type GreetingKey = "goodMorning" | "goodAfternoon" | "goodEvening";

// i18n-keys: admin.dashboardPage.goodMorning, admin.dashboardPage.goodAfternoon, admin.dashboardPage.goodEvening
const GREETING_KEYS: Record<GreetingKey, string> = {
  goodMorning: "admin.dashboardPage.goodMorning",
  goodAfternoon: "admin.dashboardPage.goodAfternoon",
  goodEvening: "admin.dashboardPage.goodEvening",
};

function greetingNow(): GreetingKey {
  const hour = new Date().getHours();
  return hour < 12 ? "goodMorning" : hour < 18 ? "goodAfternoon" : "goodEvening";
}

/**
 * The Overview hero's heading (web glow-up W6-T1): "Good morning, Rahima", by
 * the reader's clock, which the server cannot know, as the dashboard header
 * greets everyone else (common/dashboard-header.tsx); it turns with the hour.
 */
export function HeroGreeting({ name }: { name: string }) {
  const t = useTranslations();
  const [key, setKey] = useState<GreetingKey>(greetingNow);
  useEffect(() => {
    const update = () => setKey(greetingNow());
    update();
    const timer = setInterval(update, 60_000);
    return () => clearInterval(timer);
  }, []);
  const shown = name.trim() || t("common.guest");
  return <span suppressHydrationWarning>{t(GREETING_KEYS[key], { name: shown })}</span>;
}

/**
 * The overview's "Live · Updated 12:50" (admin dashboard v2, D3): the page
 * reads its figures again every minute while the tab is on screen, and at
 * once when the reader comes back to a tab left more than a minute. A tab
 * in the background reads nothing. `at` is when the server read the
 * figures shown; `updated` says so in words ("Updated 12:50"). `quiet`
 * keeps the reading and says it to a screen reader only (dashboard v4: the
 * design shows no such line; its busy hours carry the Live pill).
 */
export function DashboardLive({ at, label, updated, quiet = false }: { at: string; label: string; updated: string; quiet?: boolean }) {
  const router = useRouter();
  // When the figures on screen were read; set once mounted (render stays pure).
  const last = useRef(0);

  useEffect(() => {
    last.current = Date.now();
  }, [at]);

  useEffect(() => {
    const refresh = () => {
      last.current = Date.now();
      router.refresh();
    };
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, LIVE_REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - last.current >= LIVE_REFRESH_MS) refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [router]);

  if (quiet) {
    return (
      <span className="sr-only" data-testid="dashboard-live">
        {label} · {updated}
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-2 text-xs text-muted-foreground" data-testid="dashboard-live">
      <span className="inline-flex items-center gap-1.5 rounded-full bg-status-success/10 px-2 py-0.5 font-semibold text-status-success-ink">
        <span className="relative flex size-1.5" aria-hidden>
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-status-success opacity-60 motion-reduce:hidden" />
          <span className="relative inline-flex size-1.5 rounded-full bg-status-success" />
        </span>
        {label}
      </span>
      <span className="tabular-nums">{updated}</span>
    </span>
  );
}

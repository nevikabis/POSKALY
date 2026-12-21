"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { AppImage } from "@/components/ui/app-image";
import { cn } from "@/lib/utils";

export interface AuthSlideShow {
  /** The pictures, in order (Settings → Branding → Logos, `general.loginSlides`). */
  slides: string[];
  /** How long each stays, in seconds. */
  seconds: number;
  /** How the next comes in: pushed in from the end side, or faded over the last. */
  transition: "slide" | "fade";
}

/**
 * The sign-in pages' picture panel, the start half of the frame (components/auth/auth-sheet-frame.tsx): the business's own
 * picture filling the panel and nothing laid over it, no logo, badge or words. Rendered only when the business set at least
 * one picture (the frame leaves the panel out otherwise).
 *
 * The pictures are the business's own (Settings → Branding → Logos): with more than one, each stays `seconds` and the next
 * slides or fades in (auth-frame.css), and dots at the foot show which is up and pick one. A single picture has no dots.
 * A visitor who asks for less motion gets the pictures without the movement and without the timer.
 */
export function AuthShowcasePanel({ show, className }: { show: AuthSlideShow; className?: string }) {
  const t = useTranslations("authFlow");
  const { slides, seconds, transition } = show;
  const count = slides.length;
  // `previous` is the slide moving out (none on the first draw, so the first picture does not animate in);
  // `direction` says which side the next one comes from: a dot behind the current one brings it back from the start side.
  const [state, setState] = useState<{ active: number; previous: number | null; direction: "next" | "back" }>({ active: 0, previous: null, direction: "next" });
  const go = (index: number, direction: "next" | "back") =>
    setState((current) => (index === current.active ? current : { active: index, previous: current.active, direction }));

  // Restarted on every change, so a dot the visitor picks keeps its full time before the next.
  useEffect(() => {
    if (count < 2 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setTimeout(() => go((state.active + 1) % count, "next"), Math.max(2, seconds) * 1000);
    return () => window.clearTimeout(timer);
  }, [state.active, count, seconds]);

  return (
    <aside className={cn("auth-showcase relative isolate flex-col justify-end overflow-hidden rounded-[2rem] bg-muted", className)} data-auth-panel="" data-motion={transition}>
      {slides.map((src, index) => (
        <div
          key={`${index}-${src}`}
          aria-hidden
          className="auth-slide"
          data-state={index === state.active ? "on" : index === state.previous ? "leaving" : "off"}
          data-entrance={state.previous === null ? "none" : state.direction}
        >
          <AppImage src={src} alt="" fill sizes="50vw" priority={index === 0} className="object-cover" />
        </div>
      ))}

      {count > 1 ? (
        <div className="flex justify-center gap-1.5 pb-6" role="group" aria-label={t("slidesLabel")}>
          {slides.map((src, index) => {
            const on = index === state.active;
            return (
              <button
                key={`${index}-${src}`}
                type="button"
                aria-label={t("slideNumber", { number: index + 1, count })}
                aria-current={on ? "true" : undefined}
                onClick={() => go(index, index > state.active ? "next" : "back")}
                className="group grid h-4 place-items-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                <span className={cn("block h-1.5 rounded-full shadow-[0_0_4px_rgb(0_0_0/0.25)] transition-all duration-500", on ? "w-12 bg-white" : "w-1.5 bg-white/60 group-hover:bg-white/85")} />
              </button>
            );
          })}
        </div>
      ) : null}
    </aside>
  );
}

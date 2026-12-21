"use client";

import * as React from "react";
import { EmptyState } from "@/components/common/empty-state";
import { ArrowRight } from "@/components/icons/i/arrow-right";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Volume2 } from "@/components/icons/i/volume-2";
import { useLocale } from "next-intl";
import { Button } from "@/components/port/ui";
import { useScreenSound } from "@/components/restaurant/use-screen-sound";
import { useFullscreen } from "@/hooks/use-fullscreen";
import { speakInLanguage } from "@/lib/restaurant/screen-speech";
import { playScreenChime, unlockScreenSound } from "@/lib/restaurant/screen-sounds";
import { cn } from "@/lib/utils";
import { useDsText } from "./ds-text";
import { call } from "./screen-client";

interface Board {
  branchName: string;
  nowServing: Array<{ label: string; counter: string; calledAt: string; again: boolean }>;
  next: string[];
  speakNumbers: boolean;
  voiceLanguage: string | null;
  closed: boolean;
  theme: "light" | "dark";
  slides: Array<{ id: string; title: string; imageUrl: string }>;
  slideSeconds: number;
  shop: { name: string; logoUrl: string | null };
}

const READ_MS = 4000;
const OFFLINE_AFTER_MS = 60_000;
/** The newest call stays marked this long (OPS-D7: 10 s). */
const NEW_FOR_MS = 10_000;

/** "A-042" said as "A 42". */
const spoken = (label: string) => {
  const [letter, number] = label.split("-");
  return `${letter ?? ""} ${Number(number ?? 0)}`.trim();
};

/**
 * CG3 W4-T8 (OPS-D7): the queue board, `/{handle}/queue/board`: a paired `display` screen set to show the queue board for a
 * branch. "Now serving" rows (newest on top, marked "Now" for ten seconds), the next eight numbers and, when the shop has
 * promo slides, a slide area. A new call (or a recall, marked "Again") plays the chime and says "Ticket A 42, counter 3" in
 * the branch's language when it is set to speak. Browsers keep sound off until a tap: "Tap to turn on sound". The read
 * repeats every four seconds (the call also arrives as a `queue.called` event on this screen's channel); "Reconnecting…"
 * while it fails, and after a minute the numbers stay with "This screen is offline".
 */
// BT port: a signed-in browser for one branch (`/queue/board?branch=`), not a paired display device.
export function QueueBoardScreen({ branchId }: { branchId: string | null }) {
  const ds = useDsText();
  const locale = useLocale();
  const screen = branchId;
  const [board, setBoard] = React.useState<Board | null>(null);
  const [failing, setFailing] = React.useState(false);
  const [lastOk, setLastOk] = React.useState(() => Date.now());
  const [now, setNow] = React.useState(() => Date.now());
  const [slide, setSlide] = React.useState(0);
  const seen = React.useRef<Map<string, string> | null>(null);
  const { isFullscreen, toggleFullscreen } = useFullscreen();
  const wantsSound = Boolean(board?.speakNumbers);
  const sound = useScreenSound(wantsSound);

  const pull = React.useCallback(async () => {
    if (!screen) return;
    try {
      const answer = await call<Board>(`/api/queue/board?locationId=${screen}`);
      // A call is new when its ticket was not on the board before, or it was called again since (its time moved).
      const previous = seen.current;
      const announce = previous ? answer.nowServing.filter((row) => previous.get(row.label) !== row.calledAt) : [];
      seen.current = new Map(answer.nowServing.map((row) => [row.label, row.calledAt]));
      setBoard(answer);
      setFailing(false);
      setLastOk(Date.now());
      if (announce.length > 0 && answer.speakNumbers) {
        const newest = announce[0]!;
        playScreenChime("ticket");
        window.setTimeout(() => {
          speakInLanguage(ds("board.say", "Ticket {number}, counter {counter}", { number: spoken(newest.label), counter: newest.counter }), answer.voiceLanguage ?? locale);
        }, 700);
      }
    } catch {
      setFailing(true);
    }
  }, [screen, ds, locale]);

  React.useEffect(() => {
    if (!screen) return;
    void pull();
    const timer = window.setInterval(() => {
      setNow(Date.now());
      if (document.visibilityState === "visible") void pull();
    }, READ_MS);
    return () => window.clearInterval(timer);
  }, [screen, pull]);

  const slides = board?.slides ?? [];
  React.useEffect(() => {
    if (slides.length < 2) return;
    const timer = window.setInterval(() => setSlide((current) => (current + 1) % slides.length), (board?.slideSeconds ?? 8) * 1000);
    return () => window.clearInterval(timer);
  }, [slides.length, board?.slideSeconds]);

  if (!screen) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-background p-6">
        <EmptyState kind="empty" variant="inline" title={ds("board.noBranch", "Open this screen from Queue, with a branch chosen.")} />
      </main>
    );
  }

  const offline = failing && now - lastOk > OFFLINE_AFTER_MS;
  const slideNow = slides.length > 0 ? slides[slide % slides.length] : null;

  return (
    <main className={cn("flex h-svh flex-col overflow-hidden bg-background text-foreground", board?.theme === "dark" && "dark", isFullscreen && "cursor-none")} data-queue-board="" onDoubleClick={() => void toggleFullscreen()}>
      <header className="flex h-20 shrink-0 items-center justify-between gap-6 border-b border-border px-8">
        <div className="flex min-w-0 items-center gap-4">
          {board?.shop.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={board.shop.logoUrl} alt="" className="h-10 max-w-32 object-contain" />
          ) : null}
          <span className="truncate text-3xl font-semibold">{board?.branchName ?? ""}</span>
        </div>
        <div className="flex items-center gap-3">
          {failing ? (
            <span role="status" className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-4 py-1.5 text-lg font-medium text-ink-2">
              <span aria-hidden className="size-2 rounded-full bg-status-warning" />
              {offline ? ds("display.offline", "This screen is offline") : ds("display.reconnecting", "Reconnecting…")}
            </span>
          ) : null}
          <Clock />
        </div>
      </header>

      {board?.closed ? (
        <div className="flex flex-1 items-center justify-center">
          <p className="text-5xl font-semibold text-ink-2">{ds("board.closed", "The queue is closed.")}</p>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-[3fr_2fr]">
          <section aria-label={ds("board.nowServing", "Now serving")} className="flex min-h-0 flex-col gap-3 overflow-hidden border-e border-border p-6">
            <h2 className="text-3xl font-semibold text-ink-2">{ds("board.nowServing", "Now serving")}</h2>
            {(board?.nowServing ?? []).map((row, index) => {
              const fresh = index === 0 && now - new Date(row.calledAt).getTime() < NEW_FOR_MS;
              return (
                <div key={row.label} className={cn("relative flex h-28 items-center gap-6 rounded-card border border-border bg-card px-8", fresh && "border-action bg-action-soft")} data-queue-row={row.label}>
                  {fresh ? <span aria-hidden className="absolute inset-y-0 start-0 w-1 rounded-s-card bg-action" /> : null}
                  <span className="min-w-0 text-6xl font-bold leading-none tabular-nums xl:text-7xl">{row.label}</span>
                  <ArrowRight aria-hidden className="size-8 shrink-0 text-ink-3" />
                  <span className="text-3xl font-semibold">{ds("board.counter", "Counter {n}", { n: row.counter })}</span>
                  <span className="ms-auto flex items-center gap-2">
                    {fresh ? <span className="rounded-full bg-action px-4 py-1.5 text-lg font-semibold text-action-foreground">{ds("board.now", "Now")}</span> : null}
                    {row.again ? <span className="rounded-full border border-border px-4 py-1.5 text-lg font-medium text-ink-2">{ds("board.again", "Again")}</span> : null}
                  </span>
                </div>
              );
            })}
          </section>
          <aside className="flex min-h-0 flex-col gap-4 overflow-hidden p-6">
            <h2 className="text-3xl font-semibold text-ink-2">{ds("board.next", "Next")}</h2>
            {/* The label is sized from the list's own width (two cells), so "A-1042" fits a 1280 px screen as well as a 4K one. */}
            <ul className="@container grid grid-cols-2 gap-3">
              {(board?.next ?? []).map((label) => (
                <li key={label} className="min-w-0 rounded-card border border-border bg-card px-4 py-3 text-center text-[length:clamp(1.75rem,11cqw,4.5rem)] font-semibold leading-tight tabular-nums">
                  {label}
                </li>
              ))}
            </ul>
            {slideNow ? (
              <div className="relative mt-auto aspect-video w-full overflow-hidden rounded-card border border-border">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img key={slideNow.id} src={slideNow.imageUrl} alt={slideNow.title} className="absolute inset-0 size-full object-cover" />
              </div>
            ) : null}
          </aside>
        </div>
      )}

      {wantsSound && sound === "locked" ? (
        <div className="absolute inset-x-0 bottom-4 flex justify-center">
          <Button size="lg" onClick={() => void unlockScreenSound()}>
            <Volume2 aria-hidden className="size-5" />
            {ds("board.tapSound", "Tap to turn on sound")}
          </Button>
        </div>
      ) : null}
    </main>
  );
}

function Clock() {
  const locale = useLocale();
  const [now, setNow] = React.useState<Date | null>(null);
  React.useEffect(() => {
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  return <span className="text-3xl tabular-nums">{now ? new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(now) : ""}</span>;
}

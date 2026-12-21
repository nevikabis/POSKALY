"use client";

import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";

const NONE: ReadonlySet<string> = new Set();

/**
 * CG-36 (D-467): the customers' order board, drawn: the numbers being prepared and those ready to collect, large
 * enough to read across a room, nothing else of an order. The ready column is announced to screen readers as it
 * changes; a number that just turned ready stands out (`fresh`). The paired board (./order-board-screen.tsx) and the
 * kiosk's board (components/kiosk/kiosk-board.tsx) both draw it.
 */
export function OrderBoardView({ preparing, ready, fresh = NONE, className }: { preparing: readonly string[]; ready: readonly string[]; fresh?: ReadonlySet<string>; className?: string }) {
  const t = useTranslations("orderBoard");
  return (
    <div className={cn("grid min-h-0 flex-1 gap-4 md:grid-cols-[2fr_3fr]", className)} data-order-board-view="">
      <section aria-labelledby="order-board-preparing" className="flex min-h-0 flex-col overflow-hidden rounded-3xl border bg-muted/30" data-order-board-column="preparing">
        <h2 id="order-board-preparing" className="flex items-center justify-between border-b px-6 py-4 text-3xl font-semibold text-muted-foreground">
          {t("preparing")}
        </h2>
        {preparing.length === 0 ? (
          <p className="flex flex-1 items-center justify-center p-6 text-2xl text-muted-foreground">{t("nonePreparing")}</p>
        ) : (
          <ul className="grid flex-1 auto-rows-min grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3 overflow-hidden p-4 sm:p-6">
            {preparing.map((number, index) => (
              <li key={`${number}:${index}`} className="rounded-2xl bg-card px-2 py-4 text-center text-5xl font-bold tabular-nums text-foreground/80 shadow-sm md:text-7xl" data-order-number={number}>
                {number}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section
        aria-labelledby="order-board-ready"
        aria-live="polite"
        className="flex min-h-0 flex-col overflow-hidden rounded-3xl border-2 border-status-success/60 bg-status-success/10"
        data-order-board-column="ready"
      >
        <h2 id="order-board-ready" className="border-b border-status-success/30 px-6 py-4 text-3xl font-semibold text-status-success-ink">
          {t("ready")}
        </h2>
        {ready.length === 0 ? (
          <p className="flex flex-1 items-center justify-center p-6 text-2xl text-muted-foreground">{t("noneReady")}</p>
        ) : (
          <ul className="grid flex-1 auto-rows-min grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-4 overflow-hidden p-4 sm:p-6">
            {ready.map((number, index) => (
              <li
                key={`${number}:${index}`}
                className={cn(
                  "rounded-2xl bg-card px-2 py-5 text-center text-5xl font-extrabold tabular-nums text-status-success-ink shadow-sm md:text-7xl",
                  fresh.has(number) && "ring-4 ring-status-success motion-safe:animate-pulse",
                )}
                data-order-number={number}
                data-fresh={fresh.has(number) ? "" : undefined}
              >
                {number}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

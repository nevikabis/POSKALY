"use client";

import { useTranslations } from "next-intl";
import { TABLE_STATE_CLASSES, type TableStateKey } from "@/lib/status-registry";
import { cn } from "@/lib/utils";

/** The five steps every progress mark draws, in order: the panel's labels (`restaurant.till.rt.panel.stages.<key>`). */
export const ORDER_STAGES = ["seated", "ordered", "kitchen", "served", "paid"] as const;

/** Where a table's order stands on those steps, 0..4 (the rule that finds it is the Tables screen's, `orderStageOf`). */
export type OrderStage = 0 | 1 | 2 | 3 | 4;

/**
 * TABLES-VIEW-2 §4.3: the order-progress mark of a table, five equal segments (Seated, Ordered, Kitchen, Served, Paid); the
 * segments up to and including `stage` are reached. `on="fill"` draws it on the state's own fill (ink segments, the upcoming
 * ones ink at 20%); `on="card"` on a neutral surface (the state's solid, the upcoming ones muted). `size`: `tile` (a plan
 * tile, h-1, at most 6rem), `card` (h-1.5, full width), `panel` (h-1.5 with the five words under it, the current one bold;
 * an ordered list whose current step says `aria-current="step"`). Tile and card are decorative (`aria-hidden`): the table's
 * accessible name carries the step (`useTableWords().aria`). No motion: a colour change takes 150 ms.
 * QA round 2 (axe, 3.21:1 on the violet fill): the words of the steps not reached yet are the state's ink at 85%, which stays above 4.5:1 on
 * every state fill in light and dark (60% did not); the bars above them say how far the order is, so the words need not fade more.
 */
export function OrderStageTrack({ stage, state, size, on = "fill", className }: { stage: OrderStage; state: TableStateKey; size: "tile" | "card" | "panel"; on?: "fill" | "card"; className?: string }) {
  const t = useTranslations("restaurant.till.rt");
  const classes = TABLE_STATE_CLASSES[state];
  const reached = on === "fill" ? classes.trackOnFill : classes.solid;
  const upcoming = on === "fill" ? classes.trackOnFillUpcoming : "bg-muted";
  const bar = (index: number) => (
    <span aria-hidden className={cn("block rounded-full transition-colors duration-(--motion-fast) motion-reduce:transition-none", size === "tile" ? "h-1" : "h-1.5", index <= stage ? reached : upcoming)} />
  );

  if (size === "panel") {
    return (
      <ol className={cn("grid grid-cols-5 gap-1", className)} aria-label={t("panel.stages.label")} data-rt-stage-track="panel" data-rt-stage={stage}>
        {ORDER_STAGES.map((key, index) => (
          <li key={key} className="min-w-0 space-y-1" aria-current={index === stage ? "step" : undefined}>
            {bar(index)}
            <span className={cn("block truncate text-caption", index === stage ? "font-semibold" : index < stage ? "" : "opacity-85")}>{t(`panel.stages.${key}`)}</span>
          </li>
        ))}
      </ol>
    );
  }
  return (
    <span aria-hidden className={cn("flex gap-1", size === "tile" ? "mx-auto w-full max-w-24" : "w-full", className)} data-rt-stage-track={size} data-rt-stage={stage} data-rt-progress="">
      {ORDER_STAGES.map((key, index) => (
        <span key={key} className="min-w-0 flex-1">
          {bar(index)}
        </span>
      ))}
    </span>
  );
}

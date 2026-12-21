import { AlarmClock } from "@/components/icons/i/alarm-clock";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { Timer } from "@/components/icons/i/timer";
import type { AgeLevel } from "@/lib/restaurant/kitchen-board";
import { cn } from "@/lib/utils";
import { KDS_AGE_CLASSES } from "@/lib/status-registry";

const ICON = { calm: null, warm: Timer, late: AlarmClock, stale: CalendarClock } as const;

/**
 * POS-143: how long a ticket has waited, at the end of its first line. A calm wait is a plain figure; from half of "Late
 * after" it is an amber chip with a timer, from "Late after" a solid red one with an alarm clock: the shape and the icon
 * say it as well as the colour. `word` ("Overdue") is read to a screen reader and drawn where the card has the room.
 */
export function AgeChip({ level, word, showWord = false, className, children }: { level: AgeLevel; word?: string | null; showWord?: boolean; className?: string; children: string }) {
  const Icon = ICON[level];
  return (
    <span className={cn("inline-flex shrink-0 items-center whitespace-nowrap rounded-full font-semibold tabular-nums", Icon && "px-2", KDS_AGE_CLASSES[level].chip, level === "stale" && "text-ink-2", className)} data-kitchen-age={level}>
      {Icon ? <Icon className="size-4" aria-hidden /> : null}
      {children}
      {word ? <span className={cn(!showWord && "sr-only")}>{showWord ? `· ${word}` : word}</span> : null}
    </span>
  );
}

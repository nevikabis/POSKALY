"use client";

import { useTranslations } from "next-intl";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import type { PlanItemState } from "@/components/layout-plan/plan-editor-canvas";
import type { LayoutRoom } from "@/lib/hotel/room-layout";
import { cn } from "@/lib/utils";

/**
 * D-820: a room in the layout editor, drawn inside the canvas's box for it: its number (the biggest word) and its type. A room that
 * has no saved place yet has a dashed edge and says so; one that sits on another is red with a mark and a word (never by colour alone).
 */
export function RoomLayoutTile({ room, state, unplaced }: { room: LayoutRoom; state: PlanItemState; unplaced: boolean }) {
  const t = useTranslations("hotel.roomLayout");
  // A room made small shows its number alone, whole: a tile is never cut through a word.
  const compact = state.width < 80 || state.height < 56;
  // The third line (the state's word) needs the room to be tall enough for it.
  const roomy = state.height >= 80;
  return (
    <span
      className={cn(
        "flex size-full flex-col gap-0 overflow-hidden rounded-2xl border-2",
        compact ? "items-center justify-center px-0.5 py-0" : "px-2 py-1.5",
        state.overlapping ? "border-status-danger-line bg-status-danger-soft text-status-danger-ink" : "bg-card text-foreground",
        !state.overlapping && unplaced ? "border-dashed border-border-strong" : "",
        !state.overlapping && !unplaced ? "border-border-strong" : "",
      )}
    >
      <span className={cn("max-w-full truncate font-bold tabular-nums", compact ? "text-small" : "text-xl leading-[26px]")}>{room.number}</span>
      {compact ? null : <span className="truncate text-caption" title={room.roomType.name}>{room.roomType.name}</span>}
      {compact || !roomy ? null : state.overlapping ? (
        <span className="mt-auto inline-flex items-center gap-1 text-caption font-semibold">
          <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">{t("tileOverlaps")}</span>
        </span>
      ) : unplaced ? (
        <span className="mt-auto truncate text-caption text-ink-2">{t("tileNotPlaced")}</span>
      ) : null}
    </span>
  );
}

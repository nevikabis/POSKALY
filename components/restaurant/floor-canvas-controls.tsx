"use client";

import type { Ref } from "react";
import { Plus } from "@/components/icons/i/plus";
import { ZoomIn } from "@/components/icons/i/zoom-in";
import { ZoomOut } from "@/components/icons/i/zoom-out";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { cn } from "@/lib/utils";

/** Which part of the editor's inspector lies over the canvas now: nothing, the right drawer, or the bottom sheet. */
export type PanelOver = "none" | "drawer" | "sheet";

/**
 * The controls that float over the floor plan's canvas (the editor's toolbar is for the floors only): "Add table", the one
 * Primary, at the top right, and the zoom (out, the level that fits the tables again when pressed, in) in a small rounded
 * bar at the bottom right. They sit over the canvas's own box, so they stay in the corner while it pans and zooms, and
 * the layer lets presses through except on the controls themselves.
 *
 * `panel` keeps them reachable while the inspector lies over the canvas (V11): beside the 320 drawer they step left of it. The bottom
 * sheet (40dvh at its peek) covers the zoom bar's corner and would float over the strip the chosen table is scrolled into, so while it is
 * open both are left out: Add table is the sheet's context to the canvas, not the canvas's (QA round 3), and the pinch still zooms. They
 * are back on close. On a phone the targets are 44 px (D-32). `rootRef` gives the editor the layer, whose children's boxes the canvas keeps
 * a chosen table clear of when it pans it away from the drawer (floor-canvas.tsx `panClear`).
 */
export function FloorCanvasControls({
  scale,
  fitted,
  zoomable,
  panel,
  phone,
  onZoomBy,
  onFit,
  onAddTable,
  rootRef,
}: {
  /** The scale the canvas is drawn at, shown as a percentage once the person has zoomed. */
  scale: number;
  /** The canvas is fitted to its tables (nothing zoomed by hand): the button says "Fit", not a percentage. */
  fitted: boolean;
  /** False while the floor has no table: there is nothing to zoom. */
  zoomable: boolean;
  panel: PanelOver;
  phone: boolean;
  onZoomBy: (step: number) => void;
  onFit: () => void;
  onAddTable: () => void;
  rootRef?: Ref<HTMLDivElement>;
}) {
  const t = useTranslations("restaurant.floors");
  const tf = useFallbackTranslator(useTranslations());
  const touch = phone ? "size-11" : undefined;
  return (
    <div ref={rootRef} className="pointer-events-none absolute inset-0 z-10" data-floor-canvas-controls="">
      {panel !== "sheet" ? (
        <div className={cn("pointer-events-auto absolute top-3", panel === "drawer" ? "end-[calc(20rem+0.75rem)]" : "end-3")}>
          <Button type="button" size={phone ? "lg" : "md"} onClick={onAddTable} data-add-table="">
            <Plus className="size-4" />
            {t("addTable")}
          </Button>
        </div>
      ) : null}
      {zoomable && panel !== "sheet" ? (
        <div
          className={cn(
            "pointer-events-auto absolute flex items-center gap-1 rounded-xl border bg-card p-1 shadow-e2",
            "bottom-3",
            panel === "drawer" ? "end-[calc(20rem+0.75rem)]" : "end-3",
          )}
          role="group"
          aria-label={tf("rtbo.editor.zoom", "Zoom")}
          data-floor-zoom=""
        >
          <IconButton label={tf("rtbo.editor.zoomOut", "Zoom out")} size="sm" className={touch} type="button" onClick={() => onZoomBy(-0.2)} data-zoom="out">
            <ZoomOut className="size-4" />
          </IconButton>
          <Button type="button" size="sm" variant="quiet" className={cn("min-w-14 tabular-nums", phone && "h-11")} title={tf("rtbo.editor.fit", "Fit to the tables")} onClick={onFit} data-zoom="fit">
            {fitted ? tf("rtbo.editor.fitShort", "Fit") : `${Math.round((scale * 100) / 5) * 5}%`}
          </Button>
          <IconButton label={tf("rtbo.editor.zoomIn", "Zoom in")} size="sm" className={touch} type="button" onClick={() => onZoomBy(0.2)} data-zoom="in">
            <ZoomIn className="size-4" />
          </IconButton>
        </div>
      ) : null}
    </div>
  );
}

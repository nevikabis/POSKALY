"use client";

import { useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { clampUnit, type Point, type Quad } from "@/lib/document-capture/scan-math";
import { Button } from "@/components/ui/button";
import { STAGE_HEIGHT } from "@/components/document-capture/stage";
import { cn } from "@/lib/utils";

/**
 * POS-167 (D-872): the photo with four corners to put on the page's corners. A corner is dragged with a finger or a mouse, or moved
 * with the arrow keys (Shift for bigger steps). Corners are fractions of the photo, so the editor holds at any size; the photo is
 * shown whole (never cropped) inside the dialog's height, and each handle's touch area is 44 px though its mark is smaller.
 */

const NAMES = ["topLeft", "topRight", "bottomRight", "bottomLeft"] as const;
/** A corner's place to a ten-thousandth: what the arrow keys add up to is not 0.10500000000000002. */
const roundedUnit = (value: number) => Math.round(clampUnit(value) * 10_000) / 10_000;
const STEP = 0.005;
const BIG_STEP = 0.03;

export function CornerEditor({ src, width, height, corners, invalid, onChange }: { src: string; width: number; height: number; corners: Quad; invalid: boolean; onChange: (corners: Quad) => void }) {
  const t = useTranslations("documentCapture.scan");
  const hint = useId();
  const frame = useRef<HTMLDivElement>(null);
  /** Where in a handle the finger took hold, so the handle does not jump to the finger. */
  const grip = useRef<Point>({ x: 0, y: 0 });
  const [said, setSaid] = useState("");

  const move = (at: number, to: Point) => {
    const next = [...corners] as Quad;
    next[at] = { x: roundedUnit(to.x), y: roundedUnit(to.y) };
    onChange(next);
    return next[at]!;
  };
  const place = (at: number, event: React.PointerEvent<HTMLElement>) => {
    const box = frame.current?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return;
    move(at, { x: (event.clientX - box.left - grip.current.x) / box.width, y: (event.clientY - box.top - grip.current.y) / box.height });
  };

  return (
    <div>
      <div
        ref={frame}
        className="relative mx-auto touch-none select-none"
        style={{ aspectRatio: `${width} / ${height}`, width: `min(100%, calc(${STAGE_HEIGHT} * ${width / height}))` }}
        data-corner-frame=""
      >
        {/* The photo just taken, in this tab's memory: the image optimizer cannot read it, and its words are the instruction. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={t("photoAlt")} className="block size-full rounded-control object-contain" draggable={false} />
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 size-full" aria-hidden="true">
          <polygon points={corners.map((corner) => `${corner.x * 100},${corner.y * 100}`).join(" ")} fill="none" className={invalid ? "stroke-status-danger" : "stroke-action"} strokeWidth="2" vectorEffect="non-scaling-stroke" />
        </svg>
        {corners.map((corner, at) => (
          <Button
            key={NAMES[at]}
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t(`corner.${NAMES[at]!}`)}
            aria-describedby={hint}
            data-corner={NAMES[at]}
            className="absolute size-11 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none rounded-full p-0 hover:bg-transparent active:cursor-grabbing active:bg-transparent"
            style={{ left: `${corner.x * 100}%`, top: `${corner.y * 100}%` }}
            onPointerDown={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              grip.current = { x: event.clientX - (box.left + box.width / 2), y: event.clientY - (box.top + box.height / 2) };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) place(at, event);
            }}
            onPointerUp={(event) => event.currentTarget.releasePointerCapture(event.pointerId)}
            onKeyDown={(event) => {
              const step = event.shiftKey ? BIG_STEP : STEP;
              const by: Record<string, Point> = { ArrowLeft: { x: -step, y: 0 }, ArrowRight: { x: step, y: 0 }, ArrowUp: { x: 0, y: -step }, ArrowDown: { x: 0, y: step } };
              const shift = by[event.key];
              if (!shift) return;
              event.preventDefault();
              const now = move(at, { x: corner.x + shift.x, y: corner.y + shift.y });
              setSaid(t("cornerAt", { name: t(`corner.${NAMES[at]!}`), x: Math.round(now.x * 100), y: Math.round(now.y * 100) }));
            }}
          >
            <span className={cn("size-5 rounded-full border-2 bg-background shadow-e1", invalid ? "border-status-danger" : "border-action")} />
          </Button>
        ))}
      </div>
      <p id={hint} className="mt-2 text-small text-ink-2 pointer-coarse:sr-only">
        {t("cornerHint")}
      </p>
      <p className="sr-only" role="status" aria-live="polite">
        {said}
      </p>
    </div>
  );
}

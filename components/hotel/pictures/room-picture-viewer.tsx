"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { AppImage } from "@/components/ui/app-image";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";

/** How far a finger moves sideways to turn to the next picture. */
const SWIPE = 40;

/** POS-146: the pictures large, to show a guest: arrows, the keyboard's arrows or a swipe. Loaded when first opened. */
export function RoomPictureViewer({ pictures, name, onClose }: { pictures: readonly string[]; name: string; onClose: () => void }) {
  const t = useTranslations("roomPictures");
  const [at, setAt] = useState(0);
  const from = useRef<number | null>(null);
  const total = pictures.length;
  const turn = (by: number) => setAt((index) => (index + by + total) % total);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        className="gap-3 p-3 sm:max-w-[min(64rem,calc(100%-2rem))]"
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") turn(-1);
          else if (event.key === "ArrowRight") turn(1);
        }}
        data-testid="room-picture-viewer"
      >
        <DialogTitle className="pe-10 text-body">{name}</DialogTitle>
        <DialogDescription className="sr-only">{t("view", { name })}</DialogDescription>
        <div
          className="relative h-[min(70dvh,40rem)] w-full touch-pan-y select-none overflow-hidden rounded-card bg-muted"
          onPointerDown={(event) => (from.current = event.clientX)}
          onPointerUp={(event) => {
            const moved = from.current === null ? 0 : event.clientX - from.current;
            from.current = null;
            if (total > 1 && Math.abs(moved) > SWIPE) turn(moved < 0 ? 1 : -1);
          }}
        >
          <AppImage key={pictures[at]} src={pictures[at]} alt={t("count", { index: at + 1, total })} fill sizes="(min-width: 1024px) 1024px, 100vw" className="object-contain" draggable={false} />
        </div>
        {total > 1 ? (
          <div className="flex items-center justify-center gap-4">
            <IconButton variant="secondary" size="lg" label={t("previous")} onClick={() => turn(-1)}><ChevronLeft className="rtl:rotate-180" aria-hidden /></IconButton>
            <span className="min-w-16 text-center text-small font-medium tabular-nums" aria-live="polite">{t("count", { index: at + 1, total })}</span>
            <IconButton variant="secondary" size="lg" label={t("next")} onClick={() => turn(1)}><ChevronRight className="rtl:rotate-180" aria-hidden /></IconButton>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

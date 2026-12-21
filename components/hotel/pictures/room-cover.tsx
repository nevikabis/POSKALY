"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { AppImage } from "@/components/ui/app-image";
import { cn } from "@/lib/utils";

const RoomPictureViewer = dynamic(() => import("./room-picture-viewer").then((module) => module.RoomPictureViewer), { ssr: false });

/**
 * POS-146: a room's or a type's cover, opening the large view. `wide`: the head of the room's sheet, with "1 of 4"; `small`:
 * beside a row of a list, with the count. No picture, or none that loads: nothing is drawn. The picture comes in the size
 * its box needs (AppImage's `sizes`); the large one only when the view opens.
 */
export function RoomCover({ pictures, name, size = "wide", className }: { pictures: readonly string[] | undefined; name: string; size?: "wide" | "small"; className?: string }) {
  const t = useTranslations("roomPictures");
  const [open, setOpen] = useState(false);
  const [broken, setBroken] = useState<readonly string[]>([]);
  const shown = (pictures ?? []).filter((url) => !broken.includes(url));
  const cover = shown[0];
  if (!cover) return null;
  return (
    <>
      <button
        type="button"
        className={cn(
          "relative block shrink-0 overflow-hidden bg-muted outline-none focus-visible:ring-[3px] focus-visible:ring-ring",
          size === "wide" ? "aspect-[2/1] w-full rounded-card" : "h-12 w-16 rounded-lg",
          className,
        )}
        aria-label={t("view", { name })}
        onClick={() => setOpen(true)}
        data-room-cover={size}
      >
        <AppImage key={cover} src={cover} alt="" fill sizes={size === "wide" ? "(min-width: 640px) 384px, 100vw" : "64px"} className="object-cover" onImageError={() => setBroken((all) => [...all, cover])} />
        {size === "wide" ? (
          <span className="absolute end-2 bottom-2 rounded-full bg-black/65 px-2 py-0.5 text-caption font-semibold tabular-nums text-white">{t("count", { index: 1, total: shown.length })}</span>
        ) : shown.length > 1 ? (
          <span className="absolute end-1 bottom-1 rounded bg-black/65 px-1 text-micro font-semibold tabular-nums text-white">{shown.length}</span>
        ) : null}
      </button>
      {open ? <RoomPictureViewer pictures={shown} name={name} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

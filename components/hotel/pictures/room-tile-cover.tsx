"use client";

import { useEffect, useState } from "react";
import { AppImage } from "@/components/ui/app-image";
import { cn } from "@/lib/utils";

/** True once the map has been drawn and the browser has a moment: the pictures never hold it up. */
function useAfterMap(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (typeof window.requestIdleCallback !== "function") {
      const timer = window.setTimeout(() => setReady(true), 200);
      return () => window.clearTimeout(timer);
    }
    const idle = window.requestIdleCallback(() => setReady(true), { timeout: 1500 });
    return () => window.cancelIdleCallback(idle);
  }, []);
  return ready;
}

/**
 * POS-146: the small cover of a room on the map's tile and the phone's list, so a room is known at a glance. A corner, not a
 * background: the number, the guest, the state's word and its colour read as before. Its small size only (`sizes`), asked
 * for after the map. A picture that does not load takes its box with it. The tile is the button: this one is not.
 */
export function RoomTileCover({ url, className }: { url: string; className?: string }) {
  const ready = useAfterMap();
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return (
    <span aria-hidden data-tile-cover className={cn("relative block h-[30px] w-10 shrink-0 overflow-hidden rounded-md bg-muted", className)}>
      {ready ? <AppImage src={url} alt="" fill sizes="40px" fetchPriority="low" draggable={false} className="object-cover" onImageError={() => setBroken(true)} /> : null}
    </span>
  );
}

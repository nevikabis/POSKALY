"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { AppImage } from "@/components/ui/app-image";
import { cn } from "@/lib/utils";

/** How long each banner stays before the next fades in. */
const SLIDE_MS = 5000;

/**
 * The promotion banners over the Aisle layout's totals (Settings → POS), where
 * the customer sees them: one at a time, fading to the next every few seconds,
 * with a dot for each to jump to it. Nothing at all when there are none; they
 * are uploaded in Settings → POS, not here.
 */
export function POSPromoSlider({ images, className }: { images: string[]; className?: string }) {
  const tp = useTranslations("pos");
  const [index, setIndex] = React.useState(0);
  const count = images.length;
  const current = count > 0 ? index % count : 0;

  // Restarted on every change, so a banner picked by its dot gets its full time.
  React.useEffect(() => {
    if (count < 2) return;
    const timer = window.setTimeout(() => setIndex((value) => (value + 1) % count), SLIDE_MS);
    return () => window.clearTimeout(timer);
  }, [count, current]);

  if (count === 0) return null;

  return (
    <div aria-roledescription="carousel" aria-label={tp("aisle.ad")} className={cn("relative min-h-0 overflow-hidden rounded-2xl bg-muted/30", className)}>
      {images.map((src, slide) => (
        <AppImage
          key={src}
          src={src}
          alt=""
          fill
          sizes="420px"
          aria-hidden={slide !== current}
          className={cn("object-cover transition-opacity duration-700", slide === current ? "opacity-100" : "opacity-0")}
        />
      ))}
      {count > 1 ? (
        <div className="absolute inset-x-0 bottom-2.5 flex justify-center gap-1.5">
          {images.map((src, slide) => (
            <button
              key={src}
              type="button"
              aria-label={tp("aisle.adSlide", { number: slide + 1, count })}
              aria-current={slide === current}
              onClick={() => setIndex(slide)}
              className={cn("h-1.5 rounded-full shadow-sm transition-all", slide === current ? "w-5 bg-white" : "w-1.5 bg-white/60 hover:bg-white/80")}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

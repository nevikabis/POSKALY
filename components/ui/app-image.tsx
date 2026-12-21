"use client";

import { isTrustedRemoteUrl } from "@/lib/remote-image-domains";
import { cn } from "@/lib/utils";
import { ImageIcon } from "@/components/icons/i/image-icon";
import type { LucideIcon } from "@/components/icons/types";
import Image, { type ImageProps } from "next/image";
import { useState, type ReactNode } from "react";
import { categoryToneFor, CATEGORY_TONES } from "./avatar";

/**
 * Whether `src` is served as-is rather than through the image optimizer —
 * the one rule, shared with whatever has to predict the URL an image will be
 * fetched from (the till's offline image warm-up, lib/pos/offline-images.ts).
 *
 * Absolute URLs on hosts outside next.config's remotePatterns — e.g. media
 * uploaded while a different storage provider or custom CDN domain was
 * active — would make next/image throw at render and hide the image, so they
 * are served unoptimized straight from their origin. SVG is vector, and the
 * optimizer refuses it outright unless `dangerouslyAllowSVG` is on (which
 * would let an uploaded file run script on the store's own origin).
 */
export function isAppImageUnoptimized(src: string): boolean {
  const normalizedSrc = src.trim();
  const isUntrustedRemote =
    /^https?:\/\//i.test(normalizedSrc) && !isTrustedRemoteUrl(normalizedSrc);
  const isVector = /\.svgz?(?:[?#]|$)/i.test(normalizedSrc);
  return (
    normalizedSrc.startsWith("data:") ||
    normalizedSrc.startsWith("blob:") ||
    isVector ||
    isUntrustedRemote
  );
}

/**
 * The category tile a product thumb shows when it has no photo (DESIGN 4.10, P8): a soft category fill
 * with the category's icon in its ink. Pass `tile` to `AppImage` to get it as the fallback.
 */
export type AppImageTileOptions = {
  /** The category icon; a neutral image icon when omitted. */
  icon?: LucideIcon;
  /** One of the eight category colours; picked from `seed` (or the alt text) when omitted. */
  tone?: (typeof CATEGORY_TONES)[number]["name"];
  /** Text that picks the colour, such as the category name. */
  seed?: string;
};

type AppImageProps = Omit<ImageProps, "src" | "alt" | "onError"> & {
  src?: string | null;
  alt: string;
  fallback?: ReactNode;
  /**
   * Show the category tile when there is no picture (missing, empty or failed to load). Ignored when
   * `fallback` is given. `true` uses the defaults; an object sets the icon, colour or seed.
   */
  tile?: boolean | AppImageTileOptions;
  onImageError?: () => void;
};

/** The tile itself: fills the box when `fill` is set, else takes the image's width and height. */
export function AppImageTile({
  icon: Icon = ImageIcon,
  tone,
  seed,
  alt,
  fill,
  width,
  height,
  className,
}: AppImageTileOptions & {
  alt: string;
  fill?: boolean;
  width?: number | `${number}`;
  height?: number | `${number}`;
  className?: string;
}) {
  const picked =
    CATEGORY_TONES.find((t) => t.name === tone) ?? categoryToneFor(seed ?? alt);
  return (
    <span
      role="img"
      aria-label={alt}
      data-slot="app-image-tile"
      className={cn(
        "flex items-center justify-center overflow-hidden",
        fill ? "absolute inset-0" : "shrink-0",
        picked.className,
        className
      )}
      style={fill ? undefined : { width: Number(width) || undefined, height: Number(height) || undefined }}
    >
      <Icon aria-hidden className="size-1/2 max-h-8 max-w-8 min-h-4 min-w-4" />
    </span>
  );
}

export function AppImage({
  src,
  alt,
  className,
  fill,
  fallback,
  tile,
  onImageError,
  ...props
}: AppImageProps) {
  const [errored, setErrored] = useState(false);

  const placeholder =
    fallback ??
    (tile ? (
      <AppImageTile
        {...(typeof tile === "object" ? tile : null)}
        alt={alt}
        fill={fill}
        width={props.width}
        height={props.height}
        className={className}
      />
    ) : null);

  if (!src || errored) {
    return <>{placeholder}</>;
  }

  const normalizedSrc = src.trim();
  if (!normalizedSrc) {
    return <>{placeholder}</>;
  }

  const handleError = () => {
    setErrored(true);
    onImageError?.();
  };

  // Use Next.js Image for optimization wherever the optimizer can load the
  // source: local relative URLs and whitelisted remote hosts get automatic
  // WebP/AVIF conversion, responsive srcset, lazy loading and caching.
  //
  // No fade-in on load. The image used to start at opacity 0 and wait for
  // React's onLoad — which only runs after hydration, so on a slow phone every
  // server-rendered image (the hero, the logo, the first product cards) stayed
  // invisible until the page's JavaScript had downloaded and run, and the
  // browser's Largest Contentful Paint waited with it.
  return (
    <Image
      src={normalizedSrc}
      alt={alt}
      className={className}
      fill={fill}
      {...props}
      onError={handleError}
      unoptimized={isAppImageUnoptimized(normalizedSrc) || props.unoptimized}
    />
  );
}

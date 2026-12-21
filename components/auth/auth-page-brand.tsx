"use client";

import { useAppSettings } from "@/providers/app-settings-provider";
import { screenImage } from "@/lib/branding/brand-image";
import { useAppTheme } from "@/providers/theme-provider";
import { AppImage } from "@/components/ui/app-image";
import { cn } from "@/lib/utils";

/**
 * The business's name and logo above the sign-in card. Read from the public
 * settings (`AppSettingsProvider`), never hardcoded: a renamed business
 * signs in under its own name. With a logo set, only the logo shows; with
 * none, an initial badge and the name show. The sign-in frame shows it on a
 * phone only: on a wide screen the showcase panel carries the logo.
 */
export function AuthPageBrand({ className }: { className?: string }) {
  const { storeName, logoUrl, darkModeLogoUrl, logoVectorUrl, darkModeLogoVectorUrl } = useAppSettings();
  const { theme } = useAppTheme();
  // SVG logos (RC-4): a logo uploaded as an SVG is drawn from its vector here; the dark one stands in for the light as before.
  const light = screenImage(logoUrl, logoVectorUrl);
  const logo = theme === "dark" ? screenImage(darkModeLogoUrl, darkModeLogoVectorUrl) || light : light;

  return (
    <div className={cn("mb-6 flex flex-col items-center gap-2 text-center", className)}>
      {logo ? (
        // A fixed 160×48 box with `object-contain`, not `w-auto`: an uploaded
        // logo is rarely 10:3, and a width that follows the file while the
        // height stays at 48 is the one-sided resize next/image warns about.
        // The column is centered, so the letterboxed logo sits where it did.
        <AppImage
          src={logo}
          alt={storeName}
          width={160}
          height={48}
          className="h-12 w-40 object-contain"
          priority
        />
      ) : (
        <div
          className="grid size-12 place-items-center rounded-xl bg-primary/10 text-xl font-bold text-primary"
          aria-hidden="true"
        >
          {storeName.slice(0, 1).toUpperCase()}
        </div>
      )}
      {/* A logo already carries the name, so the text heading is only for screen readers then. */}
      <h1 className={logo ? "sr-only" : "text-lg font-semibold"}>{storeName}</h1>
    </div>
  );
}

import { Package } from "@/components/icons/i/package";
import { AppImage } from "@/components/ui/app-image";
import { INK } from "@/components/dashboard/widget-frame";
import { cn } from "@/lib/utils";

/**
 * A product's picture in a dashboard row (admin dashboard v2, D7 and D8), or a parcel where it has none or it fails to load.
 * `tile` is the overview's (dashboard v4): a 44px tile with rounded corners, the picture filling it (the owner, 24 Nov:
 * "make product images rounded"); the grey tile shows only behind the parcel when there is no picture.
 */
export function ProductThumb({ src, name, className, look }: { src: string | null; name: string; className?: string; look?: "tile" }) {
  const tile = look === "tile";
  return (
    <span
      className={cn(
        "relative flex shrink-0 items-center justify-center overflow-hidden",
        tile ? cn("rounded-tile size-11", INK.tile) : "rounded-tile border-border bg-muted size-9 border",
        className,
      )}
    >
      <AppImage
        src={src ?? ""}
        alt={name}
        fill
        sizes={tile ? "44px" : "36px"}
        className="object-cover"
        fallback={<Package className={cn("text-muted-foreground", tile ? "size-[18px]" : "size-4")} aria-hidden />}
      />
    </span>
  );
}

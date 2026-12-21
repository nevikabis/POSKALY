"use client";

import { useTranslations } from "next-intl";
import { TagScanBox } from "@/components/tags/tag-scan-box";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { lGet, type Garment, type GarmentHistory } from "@/lib/laundry/laundry-api";
import type { TagResolution } from "@/lib/tags/tags-view";

/**
 * BT L2 Laundry (D-783): the garment scan, wherever a garment is asked for (intake, the queues, QC, a batch, the hand over).
 * Lane S's `<TagScanBox>` reads the code (a scanner types it and Enter) through the tag registry; a garment's tag answers the
 * garment, a code no tag carries is tried as the garment's own number (G-…), another kind of tag is refused. A handed-over
 * garment's tag is retired: the scan still names it, and the caller decides.
 */
export function GarmentScan({ locationId, onGarment, autoFocus = false }: { locationId?: string | null; onGarment: (garment: Garment) => void; autoFocus?: boolean }) {
  const t = useTranslations("laundry.scan");

  const resolved = async (result: TagResolution) => {
    try {
      if (result.found && result.subject?.type === "garment" && result.subject.id) {
        onGarment((await lGet<GarmentHistory>(`/garments/${result.subject.id}`)).garment);
        return;
      }
      if (result.found) {
        toast.error(t("notGarment"));
        return;
      }
      onGarment(await lGet<Garment>(`/garments/by-number/${encodeURIComponent(result.code)}`));
    } catch (error) {
      toast.error(describeApiError(error, t("notFound")));
    }
  };

  return (
    <div className="max-w-md" data-testid="laundry-garment-scan">
      <TagScanBox locationId={locationId ?? null} onResolved={(result) => void resolved(result)} autoFocus={autoFocus} />
    </div>
  );
}

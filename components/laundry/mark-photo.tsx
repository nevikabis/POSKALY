"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { uploadFile } from "@/lib/media-upload/direct-upload";
import { pinAt } from "@/lib/laundry/laundry-sections";

/**
 * BT L2 Laundry (D-783, 11-laundry.md "Stain ও damage record"): a stain's or damage's photo, taken with the camera or uploaded,
 * through the files upload path (`uploadFile`: the bucket's signed PUT, then the record keeps the file's id as `photoKey`),
 * and a pin placed on it with a tap (x, y in percent of the image: `pinAt`). The garment's mark takes both (the API already
 * took the key and the pin).
 */

export interface MarkPhotoValue {
  photoKey: string;
  photoName: string | null;
  pin: { x: number; y: number } | null;
  /** The picture shown here (a local preview; the record's link is signed when read). */
  previewUrl: string | null;
}

export function MarkPhoto({ value, onChange, disabled = false }: { value: MarkPhotoValue | null; onChange: (value: MarkPhotoValue | null) => void; disabled?: boolean }) {
  const t = useTranslations("laundry.photo");
  const input = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);

  // A local preview's address is let go when it is replaced or the field goes.
  useEffect(() => {
    const url = value?.previewUrl;
    return () => {
      if (url && url.startsWith("blob:")) URL.revokeObjectURL(url);
    };
  }, [value?.previewUrl]);

  const take = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const stored = await uploadFile(file);
      onChange({ photoKey: stored._id, photoName: file.name.slice(0, 200), pin: null, previewUrl: URL.createObjectURL(file) });
    } catch (error) {
      toast.error(describeApiError(error, t("uploadFailed")));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  return (
    <div className="space-y-1" data-testid="laundry-mark-photo">
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" className="hidden" aria-label={t("take")} onChange={(event) => void take(event.target.files?.[0])} />
      {value?.previewUrl ? (
        <div className="relative inline-block max-w-[220px]">
          <button
            type="button"
            className="block cursor-crosshair"
            aria-label={t("placePin")}
            disabled={disabled}
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              onChange({ ...value, pin: pinAt(event.clientX, event.clientY, box) });
            }}
          >
            <img src={value.previewUrl} alt={value.photoName ?? t("photo")} className="max-h-40 rounded-control border border-border" />
          </button>
          {value.pin ? (
            <span
              aria-hidden
              className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-status-danger-ink shadow"
              style={{ left: `${value.pin.x}%`, top: `${value.pin.y}%` }}
            />
          ) : null}
          <p className="text-[11px] text-ink-3">{value.pin ? t("pinPlaced") : t("tapToPin")}</p>
        </div>
      ) : null}
      <div className="flex gap-1">
        <Button type="button" size="sm" variant="secondary" disabled={disabled || busy} onClick={() => input.current?.click()}>
          {value ? t("retake") : t("take")}
        </Button>
        {value ? (
          <Button type="button" size="sm" variant="ghost" disabled={disabled || busy} onClick={() => onChange(null)}>
            {t("remove")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

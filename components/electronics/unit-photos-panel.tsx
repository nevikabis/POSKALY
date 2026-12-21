"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { AttachmentStrip, type AttachmentItem } from "@/components/patterns/attachment-strip";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { uploadFile } from "@/lib/media-upload/direct-upload";
import { useFileLinks } from "./unit-photo-thumbs";

/** At most this many live photos per unit (the server's limit, `UNIT_PHOTO_LIMIT`). */
export const UNIT_PHOTO_LIMIT = 8;

export interface UnitPhoto {
  id: string;
  fileId: string;
  caption: string | null;
  addedAt: string;
}

/** How many more photos a unit takes (pure; the strip refuses past it, the server too). */
export function photosLeft(photos: readonly unknown[]): number {
  return Math.max(0, UNIT_PHOTO_LIMIT - photos.length);
}

/**
 * BT E (D-775): the photos behind a used unit's grade, on Inventory → Serial numbers (the unit's condition panel). Who may
 * grade may add (camera or file) and take one off (voided, kept); everyone else sees them. At most eight per unit.
 */
export function UnitPhotosPanel({ serialId, canEdit }: { serialId: string; canEdit: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [photos, setPhotos] = useState<UnitPhoto[]>([]);
  const [uploading, setUploading] = useState<AttachmentItem[]>([]);
  useEffect(() => {
    let live = true;
    native(api.GET("/api/v1/electronics/units/{serialId}/photos", { params: { path: { serialId } } }))
      .then((result) => live && setPhotos(result.photos as UnitPhoto[]))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [serialId]);
  const links = useFileLinks(photos.map((photo) => photo.fileId));
  const items: AttachmentItem[] = [
    ...photos.map((photo) => ({
      id: photo.id,
      kind: "image" as const,
      url: links[photo.fileId] ?? "",
      ...(links[photo.fileId] ? { thumbUrl: links[photo.fileId] } : {}),
      name: photo.caption ?? tSafe("electronics.photos.photo", "Photo"),
      size: 0,
      addedAt: photo.addedAt,
    })),
    ...uploading,
  ];

  const onAdd = async (files: File[]) => {
    for (const file of files.slice(0, photosLeft(photos))) {
      const temp = `up-${Date.now()}-${file.name}`;
      setUploading((current) => [...current, { id: temp, kind: "image", url: "", name: file.name, size: file.size, state: "uploading", progress: 0 }]);
      try {
        const stored = await uploadFile(file);
        const next = await native(api.POST("/api/v1/electronics/units/{serialId}/photos", { params: { path: { serialId } }, body: { fileId: stored._id, caption: null } }));
        setPhotos(next.photos as UnitPhoto[]);
      } catch (error) {
        toast.error(describeApiError(error, tSafe("electronics.photos.uploadFailed", "Could not add this photo")));
      } finally {
        setUploading((current) => current.filter((item) => item.id !== temp));
      }
    }
  };
  const onRemove = async (photoId: string) => {
    try {
      const next = await native(api.POST("/api/v1/electronics/units/{serialId}/photos/{photoId}/void", { params: { path: { serialId, photoId } } }));
      setPhotos(next.photos as UnitPhoto[]);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("electronics.photos.removeFailed", "Could not take this photo off")));
    }
  };

  return (
    <div data-unit-photos="" data-unit-photo-count={photos.length}>
      <AttachmentStrip
        label={tSafe("electronics.photos.title", "Condition photos")}
        help={tSafe("electronics.photos.help", "Photos of the marks, the screen and the battery reading back the grade")}
        items={items}
        accept="image/*"
        maxFiles={UNIT_PHOTO_LIMIT}
        onAdd={(files) => void onAdd(files)}
        onRemove={(id) => void onRemove(id)}
        readOnly={!canEdit}
        camera
      />
    </div>
  );
}

"use client";

import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { MediaUploader, type UploadedMedia } from "@/components/ui/media-uploader";

/**
 * One picture a setting points at (the receipt logo, the maintenance
 * background). The product form's uploader with the library on: upload a new
 * file or choose one already in storage.
 */
export function ImageUploadField(props: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  accept?: string;
  previewAlt?: string;
  previewFit?: "cover" | "contain";
  /** Optional control shown beside the label. */
  action?: ReactNode;
}) {
  const value: UploadedMedia[] = props.value
    ? [
        {
          _id: "current",
          url: props.value,
          type: "image",
          mimeType: "image/*",
          alt: props.previewAlt || props.label,
          position: 0,
        },
      ]
    : [];

  return (
    <div id={props.id} className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Label>{props.label}</Label>
        {props.action}
      </div>
      <MediaUploader
        value={value}
        onChange={(items) => props.onChange(items.find((item) => item.type === "image")?.url || "")}
        maxFiles={1}
        acceptTypes={["image"]}
        accept={props.accept}
        allowMediaLibrary
        disabled={props.disabled}
        previewFit={props.previewFit ?? "contain"}
        showCoverBadge={false}
        coverHint={false}
      />
    </div>
  );
}

"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CSSProperties, ReactNode } from "react";
import { Upload } from "@/components/icons/i/upload";
import { X } from "@/components/icons/i/x";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Image as ImageIcon } from "@/components/icons/i/image";
import { Video } from "@/components/icons/i/video";
import { Box } from "@/components/icons/i/box";
import { Star } from "@/components/icons/filled/star";
import { Trash2 } from "@/components/icons/i/trash-2";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { GripVertical } from "@/components/icons/i/grip-vertical";
import { AlertCircle } from "@/components/icons/i/alert-circle";
import { Play } from "@/components/icons/i/play";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { uploadFile } from "@/lib/media-upload/direct-upload";
import {
  fetchVimeoThumbnailUrl,
  parseExternalVideoUrl,
} from "@/lib/products/external-video";
import { ExternalVideoPlayer } from "@/components/products/external-video-player";
// Not `crypto.randomUUID`: it is missing on a till opened over plain http by IP.
import { generateId } from "@/components/catalog/option-helpers";
import { Button } from "./button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./dialog";
import { Input } from "./input";
import { YouTubeGlyph } from "./brand-glyphs";
import {
  MediaLibraryPicker,
  type PickedLibraryFile,
} from "./media-library-picker";

/**
 * Files from one pick or drop that upload at the same time. A product takes
 * hundreds of files, and opening one request per file at once would spend the
 * per-user upload limit in a burst and load the server with them all.
 */
const UPLOAD_CONCURRENCY = 4;

export type UploadedMedia = {
  _id: string;
  url: string;
  type: "image" | "video" | "external_video";
  mimeType: string;
  filename?: string;
  alt?: string;
  position?: number;
  size?: number;
  width?: number;
  height?: number;
  thumbnailUrl?: string;
  /** external_video only. */
  provider?: "youtube" | "vimeo";
  embedId?: string;
};

interface MediaUploaderProps {
  value: UploadedMedia[];
  onChange: (value: UploadedMedia[]) => void;
  /** posify-cloud (POS-146): whether files are still going up, so a form can hold its Save until they are in. */
  onBusyChange?: (busy: boolean) => void;
  maxFiles?: number;
  acceptTypes?: ("image" | "video")[];
  accept?: string;
  allowedFileExtensions?: string[];
  disabled?: boolean;
  className?: string;
  uploadTitle?: ReactNode;
  uploadDescription?: ReactNode;
  sizeGuide?: ReactNode;
  uploadZoneClassName?: string;
  mediaGridClassName?: string;
  previewAspectRatio?: string;
  previewFit?: "cover" | "contain";
  previewTileClassName?: string;
  showCoverBadge?: boolean;
  coverHint?: ReactNode | false;
  aiGenerateAction?: ReactNode;
  /** Offer "Add from URL" for YouTube/Vimeo videos (Shopify's ExternalVideo). */
  allowExternalVideo?: boolean;
  /**
   * Offer the media library, Shopify's "Select existing": a click on the zone
   * opens a picker of files already in storage, which has its own upload
   * button. "Upload new" still opens the file browser, and a drop or a paste
   * still uploads straight away. The two buttons take the zone title's place.
   * The picker filters by `acceptTypes`, not by `allowedFileExtensions`.
   */
  allowMediaLibrary?: boolean;
  hideUploadZoneWhenFull?: boolean;
  showFileCount?: boolean;
  // Soft client-side limits (the server still enforces its own): 20MB
  // image, 1024MB (1GB) video.
  maxImageSizeMB?: number;
  maxVideoSizeMB?: number;
}

const ACCEPT_MAP: Record<string, string> = {
  image:
    "image/*,.jpg,.jpeg,.png,.gif,.webp,.svg,.avif,.heic,.heif,.bmp,.tiff,.ico",
  video: "video/*,.mp4,.webm,.ogg,.mov,.avi,.mkv",
};

type MediaKind = "image" | "video";

type PendingUpload = {
  tempId: string;
  file: File;
  status: "uploading" | "error";
  error?: string;
  // Local object URL so the tile can preview while uploading.
  previewUrl: string;
  kind: MediaKind;
  // 0–100, reported by direct-to-storage uploads. Undefined while the size is
  // still unknown or when the upload goes through the server path, which has
  // no progress events.
  progress?: number;
};

function detectKind(file: File): MediaKind {
  if (file.type.startsWith("image/")) return "image";
  if (file.type.startsWith("video/")) return "video";
  return "image";
}

function formatBytes(bytes?: number): string {
  if (!bytes && bytes !== 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * An image's natural size, or null when it cannot be loaded in time. A file
 * picked from the library arrives without one — the listing reads keys, not
 * pixels — and the product gallery sizes its frames by it.
 */
function measureImage(
  url: string,
): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const image = new Image();
    const timer = setTimeout(() => resolve(null), 15_000);
    image.onload = () => {
      clearTimeout(timer);
      resolve(
        image.naturalWidth && image.naturalHeight
          ? { width: image.naturalWidth, height: image.naturalHeight }
          : null,
      );
    };
    image.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    image.src = url;
  });
}

function getFileExtension(filename: string) {
  const ext = filename.split(".").pop()?.toLowerCase();
  return ext && ext !== filename.toLowerCase() ? ext : "";
}

/** The dropzone's line under its title, by what it accepts (a key under admin.media.uploadHint). */
function getDefaultUploadDescriptionKey(acceptTypes: MediaKind[]) {
  if (acceptTypes.length === 1 && acceptTypes[0] === "image") return "admin.media.uploadHint.images";
  if (acceptTypes.length === 1 && acceptTypes[0] === "video") return "admin.media.uploadHint.videos";
  return "admin.media.uploadHint.imagesAndVideos";
}

export function MediaUploader({
  value,
  onChange,
  onBusyChange,
  maxFiles = 10,
  acceptTypes = ["image", "video"],
  accept,
  allowedFileExtensions,
  disabled = false,
  className,
  uploadTitle,
  uploadDescription,
  sizeGuide,
  uploadZoneClassName,
  mediaGridClassName,
  previewAspectRatio,
  previewFit = "cover",
  previewTileClassName,
  showCoverBadge = true,
  coverHint,
  aiGenerateAction,
  allowExternalVideo = false,
  allowMediaLibrary = false,
  hideUploadZoneWhenFull = true,
  showFileCount,
  maxImageSizeMB = 20,
  maxVideoSizeMB = 1024,
}: MediaUploaderProps) {
  const t = useTranslations();
  const [isDragging, setIsDragging] = useState(false);
  const [pendingUploads, setPendingUploads] = useState<PendingUpload[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [activeMedia, setActiveMedia] = useState<UploadedMedia | null>(null);
  const [topLevelError, setTopLevelError] = useState<string | null>(null);
  const [isUrlDialogOpen, setIsUrlDialogOpen] = useState(false);
  const [isLibraryOpen, setIsLibraryOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dropZoneRef = useRef<HTMLDivElement>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const normalizedAllowedExtensions = useMemo(
    () =>
      allowedFileExtensions?.map((ext) =>
        ext.replace(/^\./, "").toLowerCase(),
      ),
    [allowedFileExtensions],
  );
  const acceptString =
    accept ??
    (normalizedAllowedExtensions?.length
      ? normalizedAllowedExtensions.map((ext) => `.${ext}`).join(",")
      : acceptTypes.map((t) => ACCEPT_MAP[t]).join(","));
  const resolvedUploadTitle =
    uploadTitle ?? t("admin.productForm.media.dropzoneTitle");
  const resolvedUploadDescription =
    uploadDescription ??
    (acceptTypes.length === 3
      ? t("admin.productForm.media.dropzoneHelp")
      : t(getDefaultUploadDescriptionKey(acceptTypes)));
  const resolvedCoverHint =
    coverHint === undefined
      ? t("admin.productForm.media.coverHint")
      : coverHint;
  const busy = pendingUploads.some((pending) => pending.status === "uploading");
  const reportBusy = useRef(onBusyChange);
  reportBusy.current = onBusyChange;
  useEffect(() => {
    reportBusy.current?.(busy);
  }, [busy]);

  const sortedValue = useMemo(
    () => [...value].sort((a, b) => (a.position ?? 0) - (b.position ?? 0)),
    [value],
  );

  // Mirror of `value` that stays correct within a single tick. Uploads run in
  // parallel and each completion appends to the gallery; reading the captured
  // `value` prop there would give every completion the same pre-upload list,
  // so several finishing before the parent re-renders would each emit "old
  // list + my one item" and only the last one would survive.
  const valueRef = useRef(value);
  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  /**
   * Emit a new gallery, renumbering positions, and advance the mirror
   * synchronously so anything else acting in the same tick (a sibling upload
   * finishing, a delete clicked while uploads are in flight) builds on this
   * list rather than the one before it.
   */
  const commitValue = useCallback(
    (next: UploadedMedia[]) => {
      const normalized = next.map((m, idx) => ({ ...m, position: idx }));
      valueRef.current = normalized;
      onChange(normalized);
    },
    [onChange],
  );

  /** The live gallery in display order — positions win over array order. */
  const currentOrder = useCallback(
    () =>
      [...valueRef.current].sort((a, b) => (a.position ?? 0) - (b.position ?? 0)),
    [],
  );

  const appendMedia = useCallback(
    (item: UploadedMedia) => commitValue([...currentOrder(), item]),
    [commitValue, currentOrder],
  );
  const totalCount = sortedValue.length + pendingUploads.length;
  const remainingSlots = Math.max(0, maxFiles - totalCount);
  const shouldShowUploadZone = !hideUploadZoneWhenFull || remainingSlots > 0;
  const shouldShowFileCount = showFileCount ?? maxFiles > 1;

  // Reflect new value into selection: drop ids no longer present.
  useEffect(() => {
    setSelected((prev) => {
      const next = new Set<string>();
      const existing = new Set(value.map((m) => m._id));
      prev.forEach((id) => existing.has(id) && next.add(id));
      return next;
    });
  }, [value]);

  const validate = useCallback(
    (file: File): string | null => {
      const kind = detectKind(file);
      const sizeMB = file.size / 1024 / 1024;
      const limit = kind === "image" ? maxImageSizeMB : maxVideoSizeMB;
      if (sizeMB > limit) {
        return `File too large (${sizeMB.toFixed(1)}MB > ${limit}MB limit)`;
      }
      if (!acceptTypes.includes(kind)) {
        return `${kind} files are not allowed here`;
      }
      if (normalizedAllowedExtensions?.length) {
        const extension = getFileExtension(file.name);
        if (!extension || !normalizedAllowedExtensions.includes(extension)) {
          return `Only ${normalizedAllowedExtensions
            .map((ext) => ext.toUpperCase())
            .join(", ")} files are allowed`;
        }
      }
      return null;
    },
    [
      acceptTypes,
      maxImageSizeMB,
      maxVideoSizeMB,
      normalizedAllowedExtensions,
    ],
  );

  const uploadOne = useCallback(
    async (pending: PendingUpload) => {
      try {
        // Uploads go browser → R2/S3 directly when storage supports it, so
        // large files are not capped by the hosting platform's request-body
        // limit. Falls back to POST /api/upload transparently.
        const uploaded = await uploadFile(pending.file, {
          onProgress: (percent) =>
            setPendingUploads((prev) =>
              prev.map((p) =>
                p.tempId === pending.tempId ? { ...p, progress: percent } : p,
              ),
            ),
        });

        const item: UploadedMedia = {
          _id: uploaded._id,
          url: uploaded.url,
          // The uploader only accepts image/video, so the storage pipeline's
          // wider kind union (audio, document, unknown) cannot occur here;
          // fall back to the tile's own detection if it ever does.
          type:
            uploaded.type === "image" || uploaded.type === "video"
              ? uploaded.type
              : pending.kind,
          mimeType: uploaded.mimeType,
          filename: uploaded.filename,
          size: uploaded.size,
          width: uploaded.width,
          height: uploaded.height,
          // Append at the end of the gallery preserving order of completion;
          // appendMedia renumbers every position afterwards.
          position: valueRef.current.length,
        };

        appendMedia(item);

        URL.revokeObjectURL(pending.previewUrl);
        setPendingUploads((prev) =>
          prev.filter((p) => p.tempId !== pending.tempId),
        );
      } catch (err) {
        setPendingUploads((prev) =>
          prev.map((p) =>
            p.tempId === pending.tempId
              ? {
                  ...p,
                  status: "error",
                  error:
                    err instanceof Error ? err.message : "Upload failed",
                }
              : p,
          ),
        );
      }
    },
    [appendMedia],
  );

  const enqueueFiles = useCallback(
    (files: FileList | File[] | null) => {
      if (!files || disabled) return;
      const arr = Array.from(files);
      if (arr.length === 0) return;

      setTopLevelError(null);

      if (remainingSlots <= 0) {
        setTopLevelError(
          t("admin.productForm.media.maxFiles", { max: maxFiles }),
        );
        return;
      }

      const accepted: PendingUpload[] = [];
      const rejected: string[] = [];
      const withinLimit = arr.slice(0, remainingSlots);
      // Anything past the cap used to be dropped without a word, which reads
      // as "half my selection failed to upload".
      if (withinLimit.length < arr.length) {
        rejected.push(t("admin.productForm.media.maxFiles", { max: maxFiles }));
      }

      for (const file of withinLimit) {
        const error = validate(file);
        if (error) {
          rejected.push(`${file.name}: ${error}`);
          continue;
        }
        accepted.push({
          tempId: generateId(),
          file,
          status: "uploading",
          previewUrl: URL.createObjectURL(file),
          kind: detectKind(file),
        });
      }

      if (rejected.length > 0) {
        setTopLevelError(rejected.join(" · "));
      }
      if (accepted.length === 0) return;

      setPendingUploads((prev) => [...prev, ...accepted]);
      // A few at a time; each upload manages its own state and never throws.
      const queue = [...accepted];
      const drain = async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          await uploadOne(next);
        }
      };
      const workers = Math.min(UPLOAD_CONCURRENCY, queue.length);
      for (let i = 0; i < workers; i++) void drain();
    },
    [disabled, maxFiles, remainingSlots, uploadOne, validate, t],
  );

  const handleRetry = useCallback(
    (tempId: string) => {
      const target = pendingUploads.find((p) => p.tempId === tempId);
      if (!target) return;
      setPendingUploads((prev) =>
        prev.map((p) =>
          p.tempId === tempId
            ? { ...p, status: "uploading", error: undefined, progress: undefined }
            : p,
        ),
      );
      uploadOne({ ...target, status: "uploading", error: undefined });
    },
    [pendingUploads, uploadOne],
  );

  const handleDismissPending = useCallback((tempId: string) => {
    setPendingUploads((prev) => {
      const target = prev.find((p) => p.tempId === tempId);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((p) => p.tempId !== tempId);
    });
  }, []);

  const handleAddExternalVideo = useCallback(
    (item: UploadedMedia) => {
      setTopLevelError(null);
      appendMedia(item);
    },
    [appendMedia],
  );

  // Dimension lookups for picked images finish after the picker has closed,
  // and possibly after this uploader has too.
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const attachedUrls = useMemo(
    () => new Set(value.map((media) => media.url)),
    [value],
  );

  const handleLibrarySelect = useCallback(
    (files: PickedLibraryFile[]) => {
      setTopLevelError(null);
      const list = currentOrder();
      // Uploads finishing while the picker was open may have used the room
      // it was opened with.
      const room = Math.max(0, maxFiles - list.length - pendingUploads.length);
      if (files.length > room) {
        setTopLevelError(t("admin.productForm.media.maxFiles", { max: maxFiles }));
      }
      const picked = files.slice(0, room).map((file) => ({
        file,
        media: {
          _id: generateId(),
          // The stored address — `file.url` may be a signed preview URL that
          // expires within the hour.
          url: file.publicUrl,
          type: file.kind,
          mimeType: file.mimeType,
          filename: file.filename,
          size: file.size,
          width: file.width,
          height: file.height,
        } satisfies UploadedMedia,
      }));
      if (picked.length === 0) return;
      commitValue([...list, ...picked.map(({ media }) => media)]);

      for (const { file, media } of picked) {
        if (media.type !== "image" || (media.width && media.height)) continue;
        void measureImage(file.url).then((size) => {
          if (!size || !mountedRef.current) return;
          const current = currentOrder();
          // Removed again before its size came back: nothing to fill in.
          if (!current.some((item) => item._id === media._id)) return;
          commitValue(
            current.map((item) =>
              item._id === media._id ? { ...item, ...size } : item,
            ),
          );
        });
      }
    },
    [commitValue, currentOrder, maxFiles, pendingUploads.length, t],
  );

  const handleRemove = useCallback(
    (id: string) => {
      commitValue(currentOrder().filter((m) => m._id !== id));
    },
    [commitValue, currentOrder],
  );

  const handleBulkDelete = useCallback(() => {
    commitValue(currentOrder().filter((m) => !selected.has(m._id)));
    setSelected(new Set());
  }, [commitValue, currentOrder, selected]);

  const handleSetCover = useCallback(
    (id: string) => {
      const list = currentOrder();
      const target = list.find((m) => m._id === id);
      if (!target) return;
      commitValue([target, ...list.filter((m) => m._id !== id)]);
    },
    [commitValue, currentOrder],
  );

  const handleUpdateAlt = useCallback(
    (id: string, alt: string) => {
      commitValue(
        currentOrder().map((m) => (m._id === id ? { ...m, alt } : m)),
      );
      setActiveMedia((curr) =>
        curr && curr._id === id ? { ...curr, alt } : curr,
      );
    },
    [commitValue, currentOrder],
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      const list = currentOrder();
      const oldIndex = list.findIndex((m) => m._id === active.id);
      const newIndex = list.findIndex((m) => m._id === over.id);
      if (oldIndex < 0 || newIndex < 0) return;
      commitValue(arrayMove(list, oldIndex, newIndex));
    },
    [commitValue, currentOrder],
  );

  // Drag-and-drop on the upload zone.
  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      enqueueFiles(e.dataTransfer.files);
    },
    [enqueueFiles],
  );
  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);
  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    // Moving onto one of the zone's own children is not leaving it; treating
    // it as such flickered the drop state on every button crossed.
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setIsDragging(false);
  }, []);

  const handleFileSelect = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      enqueueFiles(e.target.files);
      e.target.value = "";
    },
    [enqueueFiles],
  );

  // Paste from clipboard support — listens globally only when the upload
  // zone is focused or hovered, to avoid hijacking pastes elsewhere on the
  // page.
  useEffect(() => {
    if (!shouldShowUploadZone) return;

    const handler = (e: ClipboardEvent) => {
      if (disabled) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      const files: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === "file") {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length > 0) {
        e.preventDefault();
        enqueueFiles(files);
      }
    };
    const node = dropZoneRef.current;
    if (!node) return;
    node.addEventListener("paste", handler as EventListener);
    return () => node.removeEventListener("paste", handler as EventListener);
  }, [disabled, enqueueFiles, shouldShowUploadZone]);

  // Cleanup any object URLs left over on unmount. Read through a ref: an
  // empty dependency list would otherwise capture the pending list as it was
  // on mount (always empty), leaking the previews of uploads still in flight
  // when the form is closed.
  const pendingUploadsRef = useRef<PendingUpload[]>([]);
  useEffect(() => {
    pendingUploadsRef.current = pendingUploads;
  }, [pendingUploads]);
  useEffect(() => {
    return () => {
      pendingUploadsRef.current.forEach((p) =>
        URL.revokeObjectURL(p.previewUrl),
      );
    };
  }, []);

  const hasGalleryItems = sortedValue.length > 0 || pendingUploads.length > 0;

  // A chip rather than a text link: a faint link read as a caption, and this
  // is where people look for a YouTube or Vimeo video. `relative z-10` lifts
  // it above the classic zone's invisible file input.
  const embedVideoButton = allowExternalVideo ? (
    <Button
      type="button"
      variant="outline"
      disabled={disabled}
      className="relative z-10 rounded-full bg-card"
      onClick={(event) => {
        event.stopPropagation();
        setIsUrlDialogOpen(true);
      }}
    >
      <YouTubeGlyph className="text-status-danger-ink" />
      {t("admin.productForm.media.embedVideoAction")}
    </Button>
  ) : null;

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className={cn("space-y-4", className)}>
      {aiGenerateAction ? (
        <div className="flex justify-end">{aiGenerateAction}</div>
      ) : null}

      {/* Bulk action bar — only when something is selected */}
      {selected.size > 0 && (
        <div className="flex items-center justify-between rounded-lg border bg-muted/40 px-3 py-2">
          <span className="text-sm font-medium">
            {t("admin.productForm.media.selected", {
              count: selected.size,
            })}
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setSelected(new Set())}
            >
              {t("common.clear")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={handleBulkDelete}
            >
              <Trash2 className="me-1.5 h-4 w-4" />
              {t("admin.productForm.media.deleteSelected")}
            </Button>
          </div>
        </div>
      )}

      {shouldShowUploadZone ? (
        <div
          ref={dropZoneRef}
          tabIndex={0}
          onDrop={handleDrop}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          // With the library on, a click on the zone is "Select existing";
          // its buttons keep their own clicks from reaching it.
          onClick={
            allowMediaLibrary
              ? (event) => {
                  // "Upload new" clicks the hidden input, and that click
                  // bubbles up here as well.
                  if (disabled || event.target === fileInputRef.current) return;
                  setIsLibraryOpen(true);
                }
              : undefined
          }
          onKeyDown={
            allowMediaLibrary
              ? (event) => {
                  // Still focusable while disabled (paste listens on it).
                  if (disabled || event.target !== event.currentTarget) return;
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  setIsLibraryOpen(true);
                }
              : undefined
          }
          className={cn(
            "relative outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring-soft",
            allowMediaLibrary
              ? cn(
                  "cursor-pointer rounded-control border border-dashed px-4 text-center sm:px-6",
                  // Room to breathe while empty; a slim bar above a gallery.
                  hasGalleryItems ? "py-5" : "py-10",
                  isDragging
                    ? "border-action bg-action-soft"
                    : "border-control bg-subtle hover:border-action hover:bg-action-soft",
                )
              : cn(
                  "rounded-control border border-dashed p-6",
                  isDragging
                    ? "border-action bg-action-soft"
                    : "border-control bg-subtle hover:border-action hover:bg-action-soft",
                ),
            disabled && "pointer-events-none opacity-50",
            uploadZoneClassName,
          )}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple={remainingSlots > 1}
            accept={acceptString}
            onChange={handleFileSelect}
            disabled={disabled}
            className={
              allowMediaLibrary
                ? "hidden"
                : "absolute inset-0 h-full w-full cursor-pointer opacity-0"
            }
          />
          {allowMediaLibrary ? (
            <>
              {/* Kept in place while a drag is over the zone, so the zone
                  does not change size under the pointer. */}
              <div
                className={cn(
                  "flex flex-col items-center gap-3",
                  isDragging && "invisible",
                )}
              >
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={disabled}
                    className="bg-card font-semibold"
                    onClick={(event) => {
                      event.stopPropagation();
                      fileInputRef.current?.click();
                    }}
                  >
                    <Upload />
                    {t("admin.productForm.media.uploadNew")}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={disabled}
                    className="font-semibold"
                    onClick={(event) => {
                      event.stopPropagation();
                      setIsLibraryOpen(true);
                    }}
                  >
                    {t("admin.productForm.media.selectExisting")}
                  </Button>
                  {embedVideoButton && hasGalleryItems ? (
                    <>
                      <span aria-hidden className="mx-1 hidden h-6 w-px bg-border sm:block" />
                      {embedVideoButton}
                    </>
                  ) : null}
                </div>
                {resolvedUploadDescription ? (
                  <p className="text-caption text-ink-3">
                    {resolvedUploadDescription}
                  </p>
                ) : null}
                {sizeGuide ? (
                  <p className="text-caption font-medium text-ink-3">
                    {sizeGuide}
                  </p>
                ) : null}
                {embedVideoButton && !hasGalleryItems ? (
                  <>
                    <div
                      aria-hidden
                      className="flex w-full max-w-xs items-center gap-3 text-caption text-ink-3"
                    >
                      <span className="h-px flex-1 bg-border" />
                      {t("common.or")}
                      <span className="h-px flex-1 bg-border" />
                    </div>
                    {embedVideoButton}
                  </>
                ) : null}
              </div>
              {isDragging ? (
                <p className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 text-small font-semibold text-action-ink">
                  <Upload className="h-4 w-4" />
                  {t("admin.mediaPicker.dropToUpload")}
                </p>
              ) : null}
            </>
          ) : (
            <div className="flex flex-col items-center justify-center gap-2 text-center">
              <Upload className="h-8 w-8 text-ink-3" />
              <div>
                <p className="text-sm font-medium">{resolvedUploadTitle}</p>
                {resolvedUploadDescription ? (
                  <p className="mt-1 text-caption text-ink-3">
                    {resolvedUploadDescription}
                  </p>
                ) : null}
                {sizeGuide ? (
                  <p className="mt-1 text-caption font-medium text-ink-3">
                    {sizeGuide}
                  </p>
                ) : null}
              </div>
              {embedVideoButton ? <div className="mt-1">{embedVideoButton}</div> : null}
            </div>
          )}
        </div>
      ) : null}

      {topLevelError && (
        <p className="flex items-center gap-1 text-small text-status-danger-ink">
          <AlertCircle className="h-4 w-4" />
          {topLevelError}
        </p>
      )}

      {/* Media grid (sortable) + pending tiles */}
      {(sortedValue.length > 0 || pendingUploads.length > 0) && (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <SortableContext
            items={sortedValue.map((m) => m._id)}
            strategy={rectSortingStrategy}
          >
            <div
              className={cn(
                "grid grid-cols-2 gap-3 md:grid-cols-4",
                mediaGridClassName,
              )}
            >
              {sortedValue.map((media, idx) => (
                <SortableTile
                  key={media._id}
                  media={media}
                  isCover={idx === 0}
                  isSelected={selected.has(media._id)}
                  previewAspectRatio={previewAspectRatio}
                  previewFit={previewFit}
                  previewTileClassName={previewTileClassName}
                  showCoverBadge={showCoverBadge}
                  onToggleSelect={() => toggleSelect(media._id)}
                  onOpen={() => setActiveMedia(media)}
                  onRemove={() => handleRemove(media._id)}
                  onSetCover={() => handleSetCover(media._id)}
                />
              ))}
              {pendingUploads.map((pending) => (
                <PendingTile
                  key={pending.tempId}
                  pending={pending}
                  previewAspectRatio={previewAspectRatio}
                  previewFit={previewFit}
                  previewTileClassName={previewTileClassName}
                  onRetry={() => handleRetry(pending.tempId)}
                  onDismiss={() => handleDismissPending(pending.tempId)}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>
      )}

      {shouldShowFileCount ? (
        <p className="text-caption text-ink-3">
          {t("admin.productForm.media.fileCount", {
            count: totalCount,
            max: maxFiles,
          })}
          {sortedValue.length > 0 && resolvedCoverHint && (
            <span> · {resolvedCoverHint}</span>
          )}
        </p>
      ) : null}

      {allowMediaLibrary && (
        <MediaLibraryPicker
          open={isLibraryOpen}
          onOpenChange={setIsLibraryOpen}
          kinds={acceptTypes}
          maxSelectable={remainingSlots}
          attachedUrls={attachedUrls}
          accept={acceptString}
          validateFile={validate}
          onSelect={handleLibrarySelect}
          onAddFromUrl={
            allowExternalVideo ? () => setIsUrlDialogOpen(true) : undefined
          }
        />
      )}

      {allowExternalVideo && (
        <ExternalVideoUrlDialog
          open={isUrlDialogOpen}
          onOpenChange={setIsUrlDialogOpen}
          canAdd={remainingSlots > 0}
          maxFiles={maxFiles}
          onAdd={handleAddExternalVideo}
        />
      )}

      {/* Detail / edit modal */}
      <MediaDetailModal
        media={activeMedia}
        onClose={() => setActiveMedia(null)}
        onUpdateAlt={handleUpdateAlt}
        onDelete={(id) => {
          handleRemove(id);
          setActiveMedia(null);
        }}
        onSetCover={(id) => {
          handleSetCover(id);
          setActiveMedia(null);
        }}
        canSetCover={
          activeMedia
            ? sortedValue[0]?._id !== activeMedia._id
            : false
        }
      />
    </div>
  );
}

function ExternalVideoUrlDialog({
  open,
  onOpenChange,
  canAdd,
  maxFiles,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canAdd: boolean;
  maxFiles: number;
  onAdd: (item: UploadedMedia) => void;
}) {
  const t = useTranslations();
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isAdding, setIsAdding] = useState(false);

  const close = (nextOpen: boolean) => {
    if (!nextOpen) {
      setUrl("");
      setError(null);
      setIsAdding(false);
    }
    onOpenChange(nextOpen);
  };

  const handleAdd = async () => {
    if (isAdding) return;
    if (!canAdd) {
      setError(t("admin.productForm.media.maxFiles", { max: maxFiles }));
      return;
    }
    const parsed = parseExternalVideoUrl(url);
    if (!parsed) {
      setError(t("admin.productForm.media.videoUrlInvalid"));
      return;
    }
    setError(null);
    setIsAdding(true);
    // Vimeo thumbnails need an oEmbed lookup; a failure still adds the video,
    // it just renders with a generic play tile.
    const thumbnailUrl =
      parsed.thumbnailUrl ?? (await fetchVimeoThumbnailUrl(parsed.url)) ?? undefined;
    onAdd({
      _id: generateId(),
      type: "external_video",
      url: parsed.url,
      mimeType: `external/${parsed.provider}`,
      provider: parsed.provider,
      embedId: parsed.embedId,
      thumbnailUrl,
    });
    close(false);
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("admin.productForm.media.embedVideo")}</DialogTitle>
          <DialogDescription>
            {t("admin.productForm.media.embedVideoHelp")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Input
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleAdd();
              }
            }}
            placeholder="https://www.youtube.com/watch?v=…"
            autoFocus
          />
          {error && (
            <p className="flex items-center gap-1 text-small text-status-danger-ink">
              <AlertCircle className="h-4 w-4" />
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => close(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            onClick={handleAdd}
            disabled={isAdding || !url.trim()}
          >
            {isAdding && <Loader2 className="me-1.5 h-4 w-4 animate-spin" />}
            {t("admin.productForm.media.addVideo")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MediaTypeIcon({ type }: { type: UploadedMedia["type"] }) {
  if (type === "video" || type === "external_video")
    return <Video className="h-3.5 w-3.5" />;
  return <ImageIcon className="h-3.5 w-3.5" />;
}

function MediaThumb({
  media,
  fit = "cover",
  className,
}: {
  media: UploadedMedia;
  fit?: "cover" | "contain";
  className?: string;
}) {
  const objectFitClass = fit === "contain" ? "object-contain" : "object-cover";

  if (media.type === "image") {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- uploader tiles show blob: previews and any storage host, and measure natural size
      <img
        src={media.url}
        alt={media.alt || ""}
        className={cn("h-full w-full", objectFitClass, className)}
      />
    );
  }
  if (media.type === "video") {
    return (
      <video
        src={media.url}
        muted
        playsInline
        className={cn("h-full w-full", objectFitClass, className)}
      />
    );
  }
  if (media.type === "external_video") {
    return (
      <div className={cn("relative h-full w-full bg-muted", className)}>
        {media.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- uploader tiles show blob: previews and any storage host, and measure natural size
          <img
            src={media.thumbnailUrl}
            alt={media.alt || ""}
            className={cn("h-full w-full", objectFitClass)}
          />
        ) : null}
        <span className="absolute inset-0 flex items-center justify-center">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-background/85 shadow-sm">
            <Play className="ms-px h-4 w-4 fill-current" />
          </span>
        </span>
      </div>
    );
  }
  return null;
}

function SortableTile({
  media,
  isCover,
  isSelected,
  onToggleSelect,
  onOpen,
  onRemove,
  onSetCover,
  previewAspectRatio,
  previewFit,
  previewTileClassName,
  showCoverBadge,
}: {
  media: UploadedMedia;
  isCover: boolean;
  isSelected: boolean;
  onToggleSelect: () => void;
  onOpen: () => void;
  onRemove: () => void;
  onSetCover: () => void;
  previewAspectRatio?: string;
  previewFit: "cover" | "contain";
  previewTileClassName?: string;
  showCoverBadge: boolean;
}) {
  const tUi = useTranslations("ui");
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: media._id });

  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    aspectRatio: previewAspectRatio,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        "group relative overflow-hidden rounded-lg border border-border bg-muted",
        !previewAspectRatio && "aspect-square",
        isDragging && "z-10 opacity-60 shadow-lg",
        isSelected && "ring-2 ring-primary",
        previewTileClassName,
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        className="absolute inset-0 h-full w-full"
        aria-label={tUi("media.openDetails")}
      >
        <MediaThumb media={media} fit={previewFit} />
      </button>

      {/* Drag handle (top-right, only on hover so it doesn't fight checkbox) */}
      <button
        type="button"
        {...attributes}
        {...listeners}
        className="absolute end-2 top-2 z-10 cursor-grab rounded bg-background/80 p-1 opacity-0 backdrop-blur-sm transition-opacity hover:bg-background group-hover:opacity-100 active:cursor-grabbing"
        aria-label={tUi("media.dragToReorder")}
      >
        <GripVertical className="h-3.5 w-3.5" />
      </button>

      {/* Selection checkbox (top-left) */}
      <label
        className={cn(
          "absolute start-2 top-2 z-10 flex h-5 w-5 cursor-pointer items-center justify-center rounded border bg-background/80 backdrop-blur-sm transition-opacity",
          isSelected
            ? "border-action opacity-100"
            : "border-control opacity-0 group-hover:opacity-100",
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <input
          type="checkbox"
          checked={isSelected}
          onChange={onToggleSelect}
          className="peer sr-only"
        />
        {isSelected && (
          <svg
            viewBox="0 0 12 12"
            className="h-3 w-3 fill-none stroke-primary stroke-[2]"
          >
            <path d="M2 6.5l3 3 5-7" strokeLinecap="round" />
          </svg>
        )}
      </label>

      {/* Cover badge (bottom-left, persistent) */}
      {showCoverBadge && isCover && (
        <div className="absolute bottom-2 start-2 z-10 flex items-center gap-1 rounded bg-foreground/85 px-1.5 py-0.5 text-micro font-medium text-background backdrop-blur-sm">
          <Star filled className="h-3 w-3" />
          Cover
        </div>
      )}

      {/* Type badge (bottom-right) */}
      <div className="absolute bottom-2 end-2 z-10 flex items-center gap-1 rounded bg-background/80 px-1.5 py-0.5 text-micro backdrop-blur-sm">
        <MediaTypeIcon type={media.type} />
      </div>

      {/* Quick actions row — appears on hover, doesn't block click-to-open */}
      <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center gap-1 bg-gradient-to-b from-black/50 to-transparent px-2 py-2 opacity-0 transition-opacity group-hover:opacity-100">
        {!isCover && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSetCover();
            }}
            className="pointer-events-auto rounded bg-background/90 px-1.5 py-0.5 text-micro font-medium hover:bg-background"
          >
            Set as cover
          </button>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          className="pointer-events-auto rounded bg-status-danger px-1 py-0.5 text-action-foreground hover:bg-status-danger/90"
          aria-label="Delete"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

function PendingTile({
  pending,
  onRetry,
  onDismiss,
  previewAspectRatio,
  previewFit,
  previewTileClassName,
}: {
  pending: PendingUpload;
  onRetry: () => void;
  onDismiss: () => void;
  previewAspectRatio?: string;
  previewFit: "cover" | "contain";
  previewTileClassName?: string;
}) {
  const tUi = useTranslations("ui");
  const isError = pending.status === "error";
  return (
    <div
      style={{ aspectRatio: previewAspectRatio }}
      className={cn(
        "relative overflow-hidden rounded-lg border border-border bg-muted",
        !previewAspectRatio && "aspect-square",
        isError && "border-status-danger",
        previewTileClassName,
      )}
    >
      {pending.kind === "image" ? (
        // eslint-disable-next-line @next/next/no-img-element -- uploader tiles show blob: previews and any storage host, and measure natural size
        <img
          src={pending.previewUrl}
          alt=""
          className={cn(
            "h-full w-full opacity-60",
            previewFit === "contain" ? "object-contain" : "object-cover",
          )}
        />
      ) : pending.kind === "video" ? (
        <video
          src={pending.previewUrl}
          muted
          playsInline
          className={cn(
            "h-full w-full opacity-60",
            previewFit === "contain" ? "object-contain" : "object-cover",
          )}
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center">
          <Box className="h-12 w-12 text-ink-3" />
        </div>
      )}

      <div className="absolute inset-0 flex flex-col items-center justify-center bg-background/60 backdrop-blur-[1px]">
        {!isError ? (
          <>
            <Loader2 className="h-6 w-6 animate-spin text-action-ink" />
            <p className="mt-2 text-xs font-medium">
              {typeof pending.progress === "number"
                ? `Uploading… ${pending.progress}%`
                : "Uploading…"}
            </p>
            <p className="mt-0.5 truncate px-2 text-micro text-ink-3">
              {pending.file.name}
            </p>
            {typeof pending.progress === "number" && (
              <div
                role="progressbar"
                aria-valuenow={pending.progress}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={`Uploading ${pending.file.name}`}
                className="mt-2 h-1 w-3/4 overflow-hidden rounded-full bg-muted"
              >
                <div
                  className="h-full rounded-full bg-action transition-[width] duration-200"
                  style={{ width: `${pending.progress}%` }}
                />
              </div>
            )}
          </>
        ) : (
          <>
            <AlertCircle className="h-6 w-6 text-status-danger-ink" />
            <p className="mt-2 text-xs font-medium">{tUi("fileUpload.failed")}</p>
            <p className="mt-0.5 truncate px-2 text-micro text-ink-3">
              {pending.error}
            </p>
            <div className="mt-2 flex gap-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs"
                onClick={onRetry}
              >
                <RefreshCw className="me-1 h-3 w-3" /> Retry
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                onClick={onDismiss}
              >
                Dismiss
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function MediaDetailModal({
  media,
  onClose,
  onUpdateAlt,
  onDelete,
  onSetCover,
  canSetCover,
}: {
  media: UploadedMedia | null;
  onClose: () => void;
  onUpdateAlt: (id: string, alt: string) => void;
  onDelete: (id: string) => void;
  onSetCover: (id: string) => void;
  canSetCover: boolean;
}) {
  const tUi = useTranslations("ui");
  const [naturalDims, setNaturalDims] = useState<{
    mediaId: string;
    w: number;
    h: number;
  } | null>(null);

  if (!media) return null;

  const currentNaturalDims =
    naturalDims?.mediaId === media._id ? naturalDims : null;

  return (
    <Dialog open={!!media} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        {/* `min-w-0` on the dialog's grid children: a filename is one
            unbreakable word and `truncate` makes it `nowrap`, so its
            min-content is the whole string — an auto grid track grows to that
            past the dialog's own max-width and pushes the detail column
            outside it. */}
        <DialogHeader className="min-w-0">
          <DialogTitle className="truncate pe-8" title={media.filename || undefined}>
            {media.filename || "Media details"}
          </DialogTitle>
        </DialogHeader>

        <div className="grid min-w-0 gap-4 md:grid-cols-[minmax(0,1fr)_220px]">
          <div className="flex aspect-square min-w-0 items-center justify-center overflow-hidden rounded-lg bg-muted">
            {media.type === "image" ? (
              // eslint-disable-next-line @next/next/no-img-element -- uploader tiles show blob: previews and any storage host, and measure natural size
              <img
                src={media.url}
                alt={media.alt || ""}
                onLoad={(e) =>
                  setNaturalDims({
                    mediaId: media._id,
                    w: e.currentTarget.naturalWidth,
                    h: e.currentTarget.naturalHeight,
                  })
                }
                className="max-h-full max-w-full object-contain"
              />
            ) : media.type === "video" ? (
              <video
                src={media.url}
                controls
                className="max-h-full max-w-full"
              />
            ) : media.type === "external_video" &&
              media.provider &&
              media.embedId ? (
              <div className="relative h-full w-full">
                <ExternalVideoPlayer
                  provider={media.provider}
                  embedId={media.embedId}
                  title={media.alt || media.filename || "External video"}
                  thumbnailUrl={media.thumbnailUrl}
                />
              </div>
            ) : null}
          </div>

          <div className="min-w-0 space-y-4">
            {media.type === "image" && (
              <div>
                <div className="flex items-center justify-between gap-2">
                  <label className="text-caption font-medium text-ink-3">
                    Alt text
                  </label>
                </div>
                <textarea
                  value={media.alt || ""}
                  onChange={(e) => onUpdateAlt(media._id, e.target.value)}
                  placeholder={tUi("media.altPlaceholder")}
                  rows={3}
                  className="mt-1 w-full rounded-control border border-control bg-card px-2 py-1.5 text-body outline-none focus:border-action focus:ring-[3px] focus:ring-ring-soft"
                />
                {!media.alt && (
                  <p className="mt-1 text-micro text-ink-3">
                    Alt text helps screen readers and search engines.
                  </p>
                )}
              </div>
            )}

            <dl className="space-y-1.5 text-xs">
              <div className="flex justify-between">
                <dt className="text-ink-3">Type</dt>
                <dd className="font-medium capitalize">{media.type}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-ink-3">Format</dt>
                <dd className="font-medium uppercase">
                  {media.mimeType.split("/")[1] || "—"}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-ink-3">Size</dt>
                <dd className="font-medium">{formatBytes(media.size)}</dd>
              </div>
              {(currentNaturalDims || (media.width && media.height)) && (
                <div className="flex justify-between">
                  <dt className="text-ink-3">Dimensions</dt>
                  <dd className="font-medium">
                    {currentNaturalDims
                      ? `${currentNaturalDims.w} × ${currentNaturalDims.h}`
                      : `${media.width} × ${media.height}`}
                  </dd>
                </div>
              )}
            </dl>

            <div className="space-y-2 pt-2">
              {canSetCover && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full"
                  onClick={() => onSetCover(media._id)}
                >
                  <Star className="me-1.5 h-3.5 w-3.5" />
                  Set as cover
                </Button>
              )}
              <Button
                type="button"
                variant="destructive"
                size="sm"
                className="w-full"
                onClick={() => onDelete(media._id)}
              >
                <Trash2 className="me-1.5 h-3.5 w-3.5" />
                Delete
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

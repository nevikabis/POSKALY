"use client";

import { useMemo, useRef, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Upload } from "@/components/icons/i/upload";
import { X } from "@/components/icons/i/x";
import { useTranslations } from "next-intl";
import { AppImage } from "@/components/ui/app-image";
import { Button } from "@/components/ui/button";
import { MediaLibraryPicker } from "@/components/ui/media-library-picker";
import { uploadFile } from "@/lib/media-upload/direct-upload";
import { isSvgFile, SVG_UPLOAD_MAX_BYTES, type VectorShape } from "@/lib/media-upload/vector-contract";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { PictureCropDialog } from "@/components/settings/sections/appearance/look/picture-crop-dialog";
import type { PictureSpec } from "@/components/settings/sections/appearance/look/picture-crop";

/**
 * Intrinsic pixel size of a picked file, or `undefined` when the browser cannot
 * decode it — vector sources land here in most browsers, and they need no size
 * check because they rasterize to any dimension.
 */
async function readImageSize(file: File) {
  if (typeof createImageBitmap !== "function") return undefined;
  try {
    const bitmap = await createImageBitmap(file);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return undefined;
  }
}

/** A picture the crop can open: not an SVG (kept as a vector) and not an icon file (the browser does not decode it). */
function isCroppable(file: File) {
  const extension = fileExtension(file.name);
  return file.type.startsWith("image/") && file.type !== "image/svg+xml" && !file.type.includes("icon") && extension !== "ico" && extension !== "svg";
}

function fileExtension(name: string) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function BrandAssetCard(props: {
  label: string;
  value: string;
  /**
   * The picture's new address, and with `vectorShape` the sanitized SVG's
   * address beside it ("" when the picture is not one uploaded as an SVG).
   */
  onChange: (value: string, vectorUrl?: string) => void;
  alt: string;
  uploadText: string;
  replaceText: string;
  /** Enforced, not just printed — see the size check in `onPick`. */
  maxSizeMB: number;
  /** Accepted extensions, lowercase and without the dot. Also enforced. */
  formats: readonly string[];
  recommended: string;
  /**
   * Warn when a raster source is smaller than this on either axis. Advisory
   * only: /app-icon/[spec] renders every manifest icon at exactly 192/512px,
   * upscaling when it has to, so an undersized source is soft — never
   * uninstallable.
   */
  recommendedDimension?: number;
  /**
   * Preview against a dark surface. A dark-theme logo is drawn in light ink and
   * is invisible on the default light tile.
   */
  darkPreview?: boolean;
  /**
   * An SVG keeps its vector here (the logos and the icon: drawn at every
   * size, from a 16px tab to a sign-in page). It goes through the server
   * (`POST /api/upload/vector`), which sanitizes it and stores the PNG drawn
   * from it in this shape as the picture every receipt, email, PDF and app
   * icon reads; the sanitized SVG is kept beside it for the pages. Without
   * this an SVG is stored as its PNG only.
   */
  vectorShape?: VectorShape;
  /**
   * A picture chosen from the computer opens the crop first: a frame in this shape over it, to pan and zoom, or "Use without
   * cropping". An SVG or an .ico is never cropped; neither is a picture taken from the library.
   */
  crop?: { spec: PictureSpec; place: string; name: string };
}) {
  const t = useTranslations("admin.settings.brandAssets");
  const word = useFallbackTranslator(t);
  const tUpload = useTranslations("admin.mediaPicker");
  const tMedia = useTranslations("admin.productForm.media");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isLibraryOpen, setIsLibraryOpen] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [toCrop, setToCrop] = useState<File | null>(null);

  const formatList = props.formats.map((format) => format.toUpperCase()).join(", ");
  const accept = props.formats.map((format) => `.${format}`).join(",");
  const attachedUrls = useMemo(
    () => new Set(props.value ? [props.value] : []),
    [props.value],
  );

  /** The format and size rules, for a picked file and one uploaded in the library alike. */
  const checkFile = (file: File) => {
    const extension = fileExtension(file.name);
    const accepted = extension
      ? props.formats.includes(extension)
      : file.type.startsWith("image/");
    if (!accepted) return t("wrongFormat", { formats: formatList });
    if (file.size > props.maxSizeMB * 1024 * 1024) {
      return t("tooLarge", {
        max: props.maxSizeMB,
        size: (file.size / 1024 / 1024).toFixed(1),
      });
    }
    // The server's own limit for an SVG kept as a vector (it says so too).
    if (props.vectorShape && isSvgFile(file) && file.size > SVG_UPLOAD_MAX_BYTES) {
      return word(
        "svgTooLarge",
        "An SVG needs to be under {max} KB. Simplify it or export it smaller.",
        { max: SVG_UPLOAD_MAX_BYTES / 1024 },
      );
    }
    return null;
  };

  const upload = async (file: File) => {
    setIsUploading(true);
    setProgress(0);
    try {
      // Same path as product media and the media library: straight to R2/S3
      // when the bucket allows it, so a logo is not capped by the hosting
      // platform's request-body limit (4.5MB on Vercel, 1MB on a default
      // nginx). Falls back to POST /api/upload transparently. An SVG here goes
      // to POST /api/upload/vector instead (`vectorShape`).
      const uploaded = await uploadFile(file, {
        onProgress: setProgress,
        vectorShape: props.vectorShape,
      });
      props.onChange(uploaded.url, uploaded.vectorUrl ?? "");
    } catch (uploadError) {
      setError(
        uploadError instanceof Error && uploadError.message
          ? uploadError.message
          : tUpload("uploadFailed"),
      );
    } finally {
      setIsUploading(false);
    }
  };

  const onPick = async (fileList: FileList | null) => {
    const file = fileList?.[0];
    if (!file) return;

    setError(null);
    setNotice(null);

    try {
      const rejection = checkFile(file);
      if (rejection) {
        setError(rejection);
        return;
      }

      if (props.recommendedDimension) {
        const size = await readImageSize(file);
        if (
          size &&
          (size.width < props.recommendedDimension ||
            size.height < props.recommendedDimension)
        ) {
          setNotice(
            t("tooSmall", {
              dimension: props.recommendedDimension,
              width: size.width,
              height: size.height,
            }),
          );
        }
      }

      if (props.crop && isCroppable(file)) {
        setToCrop(file);
        return;
      }
      await upload(file);
    } finally {
      // Always clear, so re-picking the same file after a rejection still fires
      // a change event.
      if (inputRef.current) {
        inputRef.current.value = "";
      }
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    if (isUploading) return;
    void onPick(e.dataTransfer.files);
  };

  return (
    <div className="space-y-4">
      <span className="text-body font-medium text-foreground">{props.label}</span>

      <div
        className="relative flex flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed px-4 py-8 transition-colors cursor-pointer hover:border-primary/40 hover:bg-muted/30"
        // As on the product form: a click on the zone is "Select existing";
        // "Upload new" clicks the hidden input, whose click bubbles here too.
        onClick={(e) => {
          if (isUploading || e.target === inputRef.current) return;
          setIsLibraryOpen(true);
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={handleDrop}
      >
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          onChange={(e) => void onPick(e.target.files)}
          disabled={isUploading}
          className="hidden"
          aria-label={`${props.label}-file`}
        />

        {props.value && (
          <div className="relative">
            <div
              className={`h-16 w-16 overflow-hidden rounded-lg border ${
                props.darkPreview ? "bg-neutral-900" : "bg-muted/50"
              }`}
            >
              <AppImage
                src={props.value}
                alt={props.alt}
                className="h-full w-full object-contain"
                width={64}
                height={64}
              />
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                props.onChange("");
              }}
              disabled={isUploading}
              className="absolute -top-2 -right-2 flex h-5 w-5 items-center justify-center rounded-full bg-destructive text-destructive-foreground shadow-sm transition-transform hover:scale-110"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {isUploading ? (
          <>
            <Loader2 className="h-5 w-5 animate-spin text-action-ink" />
            <p className="text-sm font-medium text-foreground">
              {/* Progress only reports on the direct-to-storage path; the
                  server fallback has none, so it stays a plain "Uploading…". */}
              {progress > 0
                ? t("uploadingProgress", { progress })
                : tUpload("uploading")}
            </p>
          </>
        ) : (
          <div className="flex flex-col items-center gap-2 text-center">
            <p className="sr-only">
              {props.value ? props.replaceText : props.uploadText}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="bg-card font-semibold"
                onClick={(e) => {
                  e.stopPropagation();
                  inputRef.current?.click();
                }}
              >
                <Upload />
                {tMedia("uploadNew")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="font-semibold"
                onClick={(e) => {
                  e.stopPropagation();
                  setIsLibraryOpen(true);
                }}
              >
                {tMedia("selectExisting")}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t("dropHint")}</p>
          </div>
        )}

        {error && <p className="text-xs text-destructive">{error}</p>}
        {notice && !error && (
          <p className="text-center text-xs text-muted-foreground">{notice}</p>
        )}
      </div>

      <div className="space-y-1.5 text-xs">
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">{t("maxSize")}</span>
          <span className="font-medium">{props.maxSizeMB} MB</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">{t("formats")}</span>
          <span className="font-medium">{formatList}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">{t("recommended")}</span>
          <span className="font-medium">{props.recommended}</span>
        </div>
      </div>

      {props.crop ? (
        <PictureCropDialog
          file={toCrop}
          spec={props.crop.spec}
          title={props.crop.place}
          name={props.crop.name}
          onCancel={() => setToCrop(null)}
          onSkip={(picture) => {
            setToCrop(null);
            void upload(picture);
          }}
          onDone={(picture) => {
            setToCrop(null);
            void upload(picture);
          }}
        />
      ) : null}

      <MediaLibraryPicker
        open={isLibraryOpen}
        onOpenChange={setIsLibraryOpen}
        kinds={["image"]}
        maxSelectable={1}
        attachedUrls={attachedUrls}
        accept={accept}
        validateFile={checkFile}
        vectorShape={props.vectorShape}
        onSelect={(files) => {
          const file = files[0];
          if (!file) return;
          setNotice(null);
          // The library lists every image; this asset takes only its formats.
          const extension = fileExtension(file.filename || file.key);
          if (extension && !props.formats.includes(extension)) {
            setError(t("wrongFormat", { formats: formatList }));
            return;
          }
          // An SVG in the library was stored as sent, before uploads were
          // sanitized: it is used only once uploaded again (and checked).
          if (extension === "svg") {
            setError(
              word(
                "svgUploadAgain",
                "Upload this SVG again to use it: an SVG is checked when it is uploaded.",
              ),
            );
            return;
          }
          setError(null);
          // The stored address — `file.url` may be a signed preview URL. A
          // file just uploaded here as an SVG brings its vector along.
          props.onChange(file.publicUrl, file.vectorUrl ?? "");
        }}
      />
    </div>
  );
}

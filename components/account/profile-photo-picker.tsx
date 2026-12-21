"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Upload } from "@/components/icons/i/upload";
import { X } from "@/components/icons/i/x";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { MediaLibraryPicker, type PickedLibraryFile } from "@/components/ui/media-library-picker";
import { toast } from "@/components/ui/toast-notification";
import { useRouter } from "@/hooks/use-locale-navigation";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { cn } from "@/lib/utils";

const MAX_SIZE_MB = 5;
const ACCEPT = "image/png,image/jpeg,image/webp,image/gif";
const PHOTO_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif"]);
const NO_ATTACHED_URLS: ReadonlySet<string> = new Set();

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts.length > 1 ? `${parts[0]![0]}${parts[parts.length - 1]![0]}` : (parts[0]?.slice(0, 2) ?? "?")).toUpperCase();
}

/**
 * The person's own photo on the profile: shown, changed or taken off. The header avatar reads it from the session.
 * As everywhere an image is added, it can be a new upload or one chosen from the media library, which every
 * role may browse; the library's own Upload shows only to who may add to it (`canUploadMedia`).
 */
export function ProfilePhotoPicker({
  name,
  image,
  canUploadMedia = false,
  disabled,
}: {
  name: string;
  image?: string | null;
  canUploadMedia?: boolean;
  disabled?: boolean;
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"upload" | "library" | "remove" | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [dragging, setDragging] = useState(false);

  const tooLargeMessage = tSafe("profile.photoTooLarge", "Choose an image under {max} MB", { max: MAX_SIZE_MB });
  const wrongTypeMessage = tSafe("profile.photoWrongType", "Use a PNG, JPG, WebP or GIF image");

  const chooseFromLibrary = async (file: PickedLibraryFile | undefined) => {
    if (!file) return;
    const extension = (file.filename || file.key).split(".").pop()?.toLowerCase() ?? "";
    if (!PHOTO_EXTENSIONS.has(extension)) {
      toast.error(wrongTypeMessage);
      return;
    }
    if (file.size > MAX_SIZE_MB * 1024 * 1024) {
      toast.error(tooLargeMessage);
      return;
    }
    setBusy("library");
    try {
      await apiClient.post("/api/profile/photo", { key: file.key });
      toast.success(tSafe("profile.photoSaved", "Your photo is saved"));
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("profile.photoFailed", "Your photo was not saved")));
    } finally {
      setBusy(null);
    }
  };

  const upload = async (file: File) => {
    if (file.size > MAX_SIZE_MB * 1024 * 1024) {
      toast.error(tooLargeMessage);
      return;
    }
    setBusy("upload");
    try {
      const body = new FormData();
      body.append("file", file);
      const response = await fetch("/api/profile/photo", { method: "POST", body });
      const json = (await response.json().catch(() => null)) as {
        success?: boolean;
        message?: string;
        errors?: Record<string, string[]>;
      } | null;
      if (!response.ok || !json?.success) {
        throw new Error(Object.values(json?.errors ?? {})[0]?.[0] || json?.message || tSafe("profile.photoFailed", "Your photo was not saved"));
      }
      toast.success(tSafe("profile.photoSaved", "Your photo is saved"));
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : tSafe("profile.photoFailed", "Your photo was not saved"));
    } finally {
      setBusy(null);
      if (input.current) input.current.value = "";
    }
  };

  const remove = async () => {
    setBusy("remove");
    try {
      await apiClient.delete("/api/profile/photo");
      toast.success(tSafe("profile.photoRemoved", "Your photo is removed"));
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("profile.photoRemoveFailed", "Your photo was not removed")));
    } finally {
      setBusy(null);
    }
  };

  const blocked = disabled || busy !== null;

  return (
    <div className="max-w-sm space-y-2">
      {/* The same zone as every other image in the app (Settings → General's
          logo card): a click on it is "Select existing", a drop uploads. */}
      <div
        tabIndex={blocked ? -1 : 0}
        aria-label={t("admin.productForm.media.selectExisting")}
        onClick={(event) => {
          // "Upload new" clicks the hidden input, whose click bubbles here too.
          if (blocked || event.target === input.current) return;
          setLibraryOpen(true);
        }}
        onKeyDown={(event) => {
          if (blocked || event.target !== event.currentTarget) return;
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          setLibraryOpen(true);
        }}
        onDragOver={(event) => {
          event.preventDefault();
          if (!blocked) setDragging(true);
        }}
        onDragLeave={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          setDragging(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          const file = event.dataTransfer.files?.[0];
          if (file && !blocked) void upload(file);
        }}
        className={cn(
          "flex flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed px-4 py-6 text-center outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
          dragging ? "border-primary bg-primary/5" : "hover:border-primary/40 hover:bg-muted/30",
          blocked ? "cursor-default" : "cursor-pointer",
          disabled && "opacity-60",
        )}
      >
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void upload(file);
          }}
        />

        <div className="relative">
          <Avatar className="size-16 text-lg">
            {image ? <AvatarImage src={image} alt={name} className="object-cover" /> : null}
            <AvatarFallback className="bg-action-soft text-action-ink font-medium">{initialsOf(name)}</AvatarFallback>
          </Avatar>
          {image ? (
            <button
              type="button"
              aria-label={tSafe("profile.removePhoto", "Remove")}
              title={tSafe("profile.removePhoto", "Remove")}
              disabled={blocked}
              onClick={(event) => {
                event.stopPropagation();
                void remove();
              }}
              className="absolute -top-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full bg-destructive text-destructive-foreground shadow-sm transition-transform hover:scale-110 disabled:opacity-50"
            >
              <X className="h-3 w-3" />
            </button>
          ) : null}
        </div>

        {busy !== null ? (
          <p className="flex items-center gap-2 text-sm font-medium">
            <Loader2 className="h-4 w-4 animate-spin text-action-ink" />
            {busy === "remove" ? tSafe("profile.removingPhoto", "Removing…") : t("admin.mediaPicker.uploading")}
          </p>
        ) : (
          <div className="flex flex-col items-center gap-2">
            <div className="flex flex-wrap items-center justify-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="bg-card font-semibold"
                disabled={blocked}
                onClick={(event) => {
                  event.stopPropagation();
                  input.current?.click();
                }}
              >
                <Upload />
                {t("admin.productForm.media.uploadNew")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="font-semibold"
                disabled={blocked}
                onClick={(event) => {
                  event.stopPropagation();
                  setLibraryOpen(true);
                }}
              >
                {t("admin.productForm.media.selectExisting")}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t("admin.settings.brandAssets.dropHint")}</p>
          </div>
        )}
      </div>
      <p className="text-muted-foreground text-xs">
        {tSafe("profile.photoHint", "PNG, JPG, WebP or GIF, up to {max} MB. It is cropped to a square.", { max: MAX_SIZE_MB })}
      </p>
      <MediaLibraryPicker
        open={libraryOpen}
        onOpenChange={setLibraryOpen}
        kinds={["image"]}
        maxSelectable={1}
        attachedUrls={NO_ATTACHED_URLS}
        accept={ACCEPT}
        allowUpload={canUploadMedia}
        validateFile={(file) => {
          const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
          if (!PHOTO_EXTENSIONS.has(extension) && !ACCEPT.split(",").includes(file.type)) return wrongTypeMessage;
          return file.size > MAX_SIZE_MB * 1024 * 1024 ? tooLargeMessage : null;
        }}
        onSelect={(files) => void chooseFromLibrary(files[0])}
      />
    </div>
  );
}

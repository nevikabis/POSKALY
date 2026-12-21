"use client";

import { useCallback, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { Eye } from "@/components/icons/i/eye";
import { FileText } from "@/components/icons/i/file-text";
import { ImageIcon } from "@/components/icons/i/image-icon";
import { Loader2 } from "@/components/icons/i/loader-2";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { Upload } from "@/components/icons/i/upload";
import { X } from "@/components/icons/i/x";
import { cn } from "@/lib/utils";
import { AppImage } from "@/components/ui/app-image";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

type UploadResponse = { success?: boolean; message?: unknown; data?: unknown };

const DEFAULT_ACCEPT = "image/png,image/jpeg,image/webp,application/pdf";

/** ".pdf" or an "application/pdf" type — a receipt is as often a bill as a photo. */
function isPdf(name: string, type?: string) {
  return type === "application/pdf" || /\.pdf$/i.test(name);
}

/** The last path segment of a stored URL, which is all a saved value carries. */
function nameFromUrl(url: string) {
  try {
    const path = url.startsWith("http") ? new URL(url).pathname : url;
    return decodeURIComponent(path.split("/").filter(Boolean).pop() || url);
  } catch {
    return url;
  }
}

/** The public media upload — the default for fields whose files are not private. */
async function uploadToMediaLibrary(file: File): Promise<string> {
  const formData = new FormData();
  formData.append("files", file);
  const res = await fetch("/api/upload", { method: "POST", body: formData });
  const json = (await res.json()) as UploadResponse;
  const items = Array.isArray(json?.data) ? (json.data as unknown[]) : [];
  const url = (items[0] as { url?: unknown } | undefined)?.url;
  if (json?.success !== true || typeof url !== "string" || !url) {
    throw new Error(typeof json?.message === "string" ? json.message : "");
  }
  return url;
}

function formatSize(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * One file, attached — the field behind expense receipts, payout proof and
 * anything else whose value is evidence rather than decoration.
 *
 * Replaces the row of a permanent grey preview square, a URL text box and two
 * icon-only buttons that `ImageUploadField` renders. Three things were wrong
 * with that shape and are fixed here: the primary affordance was typing a URL,
 * which nobody has; the empty square said "image missing" rather than "nothing
 * attached yet"; and a PDF — what a landlord or an accountant actually sends —
 * could not be attached at all.
 *
 * The value is still the stored URL, so callers and their APIs are unchanged.
 * The file name and size are only known for a file uploaded in this session; a
 * value loaded from the server shows the name its URL ends with.
 */
export function FileUploadField({
  id,
  label,
  hint,
  value,
  onChange,
  accept = DEFAULT_ACCEPT,
  maxSizeMb = 10,
  disabled = false,
  /** Attached file, no controls — a closed period, or a viewer without rights. */
  readOnly = false,
  readOnlyHint,
  className,
  upload: uploadFile,
  viewUrl = (stored: string) => stored,
  onUploadingChange,
  invalid = false,
  required = false,
}: {
  id: string;
  label?: string;
  /** The label ends in the red required star. */
  required?: boolean;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  accept?: string;
  maxSizeMb?: number;
  disabled?: boolean;
  readOnly?: boolean;
  readOnlyHint?: string;
  className?: string;
  /**
   * Stores the file and resolves to the value to keep. Defaults to the public
   * media upload; a field whose files must stay private (expense receipts)
   * passes its own, which resolves to a storage key.
   */
  upload?: (file: File) => Promise<string>;
  /** Where "View" and the preview load a stored value from. */
  viewUrl?: (value: string) => string;
  /** Told when an upload starts and ends, so a form can wait for it. */
  onUploadingChange?: (uploading: boolean) => void;
  /** Marks the field as the one a form's error is about. */
  invalid?: boolean;
}) {
  const t = useTranslations();
  const text = useFallbackTranslator(t);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Known only for a file picked here; a saved value has just its URL. */
  const [picked, setPicked] = useState<{ name: string; size: number } | null>(
    null,
  );

  const busy = disabled || isUploading;

  const upload = useCallback(
    async (file: File) => {
      setError(null);

      if (file.size > maxSizeMb * 1024 * 1024) {
        setError(
          text("ui.fileUpload.tooLarge", "That file is larger than {size} MB", {
            size: maxSizeMb,
          }),
        );
        return;
      }

      // Types are checked here as well as by the picker: a drop bypasses the
      // input's `accept` entirely, so without this a .tiff scan reached the
      // server and came back as an opaque failure.
      const allowed = accept
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean);
      const matches = allowed.some((entry) =>
        entry.endsWith("/*")
          ? file.type.startsWith(entry.slice(0, -1))
          : entry.startsWith(".")
            ? file.name.toLowerCase().endsWith(entry.toLowerCase())
            : file.type === entry,
      );
      if (allowed.length > 0 && !matches) {
        setError(
          text(
            "ui.fileUpload.wrongType",
            "That file type isn't accepted. Use a PDF, PNG, JPG or WebP file.",
          ),
        );
        return;
      }

      setIsUploading(true);
      onUploadingChange?.(true);
      try {
        const stored = uploadFile
          ? await uploadFile(file)
          : await uploadToMediaLibrary(file);
        setPicked({ name: file.name, size: file.size });
        onChange(stored);
      } catch (uploadError) {
        setError(
          uploadError instanceof Error && uploadError.message
            ? uploadError.message
            : text("ui.fileUpload.failed", "Upload failed"),
        );
      } finally {
        setIsUploading(false);
        onUploadingChange?.(false);
        // Allow re-picking the same file after a failure or a removal.
        if (inputRef.current) inputRef.current.value = "";
      }
    },
    [accept, maxSizeMb, onChange, onUploadingChange, text, uploadFile],
  );

  const onDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    if (busy || readOnly) return;
    const file = event.dataTransfer.files?.[0];
    if (file) void upload(file);
  };

  const name = picked?.name || (value ? nameFromUrl(value) : "");
  const pdf = Boolean(value) && isPdf(name);

  // The hint sits after the label and wraps under it on a narrow screen,
  // instead of being squeezed into the label's own row beside it.
  const fieldLabel = label ? (
    <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
      <Label htmlFor={id} required={required} className={readOnly ? "text-ink-3" : undefined}>
        {label}
      </Label>
      {hint ? (
        <span className="text-caption text-ink-3">{hint}</span>
      ) : null}
    </div>
  ) : null;

  const fileInput = (
    <input
      ref={inputRef}
      id={id}
      type="file"
      accept={accept}
      className="hidden"
      disabled={busy}
      onChange={(event) => {
        const file = event.target.files?.[0];
        if (file) void upload(file);
      }}
    />
  );

  // Uploading — the file is named while it travels, so a slow connection is
  // legible as progress rather than as a frozen dialog.
  if (isUploading) {
    return (
      <div className={cn("space-y-2", className)}>
        {fieldLabel}
        <div className="flex h-[92px] items-center gap-3 rounded-control border border-border bg-card px-3 shadow-e1">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-muted text-ink-3">
            <Loader2 className="size-[18px] animate-spin" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-small font-medium">
              {picked?.name || text("ui.fileUpload.uploading", "Uploading…")}
            </p>
            <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
              <div className="h-1 w-1/2 animate-pulse rounded-full bg-action" />
            </div>
            <p className="mt-1 text-caption text-ink-3">
              {text("ui.fileUpload.uploading", "Uploading…")}
            </p>
          </div>
        </div>
        {fileInput}
      </div>
    );
  }

  // Attached.
  if (value) {
    return (
      <div className={cn("space-y-2", className)}>
        {fieldLabel}
        <div
          className={cn(
            "flex h-[92px] items-center gap-3 rounded-control border border-border bg-card px-3 shadow-e1",
            readOnly && "bg-subtle shadow-none",
          )}
        >
          {pdf ? (
            <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-status-danger-soft text-status-danger-ink">
              <FileText className="size-[18px]" />
            </span>
          ) : (
            <span className="relative size-11 shrink-0 overflow-hidden rounded-lg border bg-muted">
              <AppImage
                src={viewUrl(value)}
                alt={name}
                width={44}
                height={44}
                // A private file is served to the signed-in admin only; the
                // image optimizer fetches without their session.
                unoptimized={viewUrl(value) !== value}
              />
            </span>
          )}
          <div className="min-w-0 flex-1">
            <p
              className={cn(
                "truncate text-small font-medium",
                readOnly && "text-ink-3",
              )}
            >
              {name}
            </p>
            <p className="mt-0.5 truncate text-caption text-ink-3">
              {readOnly
                ? readOnlyHint ||
                  text("ui.fileUpload.readOnly", "This period is closed")
                : picked
                  ? formatSize(picked.size)
                  : text("ui.fileUpload.attached", "Attached")}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button type="button" variant="ghost" size="sm" asChild>
              <a href={viewUrl(value)} target="_blank" rel="noreferrer">
                <Eye className="size-3.5 text-ink-3" />
                {text("ui.fileUpload.view", "View")}
              </a>
            </Button>
            {readOnly ? null : (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => inputRef.current?.click()}
                >
                  <RefreshCw className="size-3.5 text-ink-3" />
                  {text("ui.fileUpload.replace", "Replace")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={busy}
                  aria-label={text("ui.fileUpload.remove", "Remove file")}
                  onClick={() => {
                    setPicked(null);
                    setError(null);
                    onChange("");
                  }}
                >
                  <X className="size-3.5 text-ink-3" />
                </Button>
              </>
            )}
          </div>
        </div>
        {fileInput}
      </div>
    );
  }

  // Empty, or rejected — the message replaces the hint rather than joining it,
  // so the reason a file did not attach is the only thing being read.
  return (
    <div className={cn("space-y-2", className)}>
      {fieldLabel}
      {error ? (
        <div className="flex h-[92px] items-center gap-3 rounded-control border border-status-danger-line bg-status-danger-soft px-3">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-status-danger-soft text-status-danger-ink">
            <AlertTriangle className="size-[18px]" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-small font-medium">
              {text("ui.fileUpload.notAttached", "Nothing attached")}
            </p>
            <p className="mt-0.5 text-caption text-status-danger-ink">{error}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
          >
            {text("ui.fileUpload.chooseAnother", "Choose another")}
          </Button>
        </div>
      ) : (
        <div
          role="button"
          tabIndex={disabled ? -1 : 0}
          aria-disabled={disabled}
          aria-label={label || text("ui.fileUpload.browse", "browse")}
          onClick={() => {
            if (!busy) inputRef.current?.click();
          }}
          onKeyDown={(event) => {
            if (busy) return;
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              inputRef.current?.click();
            }
          }}
          onDragOver={(event) => {
            event.preventDefault();
            if (!busy && !isDragging) setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={onDrop}
          className={cn(
            "flex h-[92px] cursor-pointer flex-col items-center justify-center gap-1.5 rounded-control border border-dashed border-control bg-subtle text-center transition-colors",
            "hover:border-action hover:bg-action-soft",
            invalid && "border-status-danger",
            isDragging && "border-action bg-action-soft",
            disabled && "cursor-not-allowed border-border bg-muted text-disabled hover:border-border hover:bg-muted",
          )}
        >
          {isDragging ? (
            <>
              <Upload className="size-5 text-action-ink" />
              <p className="text-small font-medium text-action-ink">
                {text("ui.fileUpload.dropToAttach", "Drop to attach")}
              </p>
            </>
          ) : (
            <>
              <ImageIcon className="size-5 text-ink-3" />
              <p className="text-small text-ink-2">
                {text("ui.fileUpload.dropHere", "Drop a file here or")}{" "}
                <span className="font-medium text-action-ink">
                  {text("ui.fileUpload.browse", "browse")}
                </span>
              </p>
              <p className="text-caption text-ink-3/80">
                {text("ui.fileUpload.limits", "PDF, PNG, JPG or WebP")} ·{" "}
                {text("ui.fileUpload.upTo", "up to {size} MB", {
                  size: maxSizeMb,
                })}
              </p>
            </>
          )}
        </div>
      )}
      {fileInput}
    </div>
  );
}

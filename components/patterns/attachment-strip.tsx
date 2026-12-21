"use client";

import * as React from "react";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { FileText } from "@/components/icons/i/file-text";
import { Plus } from "@/components/icons/i/plus";
import { X } from "@/components/icons/i/x";
import { cn } from "@/lib/utils";
import { Button, PlainButton } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useKitText } from "./kit-text";

export interface AttachmentItem {
  id: string;
  kind: "image" | "file";
  /** Full file (a private document uses an expiring link the page supplies). */
  url: string;
  thumbUrl?: string;
  name: string;
  /** Bytes. */
  size: number;
  /** A slot tag ("id_front") or a free tag ("Before"). */
  tag?: string;
  state?: "uploading" | "failed";
  /** 0 to 1. */
  progress?: number;
  addedBy?: string;
  addedAt?: string;
}

export interface AttachmentSlot {
  tag: string;
  label: string;
  required?: boolean;
}

const formatSize = (bytes: number) => (bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const extension = (name: string) => (name.split(".").pop() ?? "").slice(0, 4).toUpperCase();

/** K11 AttachmentStrip: photos and files on a record (job photos, ID documents, proof of delivery, a PO file). */
export function AttachmentStrip({
  label,
  help,
  items,
  slots,
  tags,
  accept = "image/*,application/pdf",
  maxFiles = 10,
  maxSize = 10 * 1024 * 1024,
  onAdd,
  onRemove,
  onRetry,
  onCancel,
  camera = false,
  readOnly = false,
  className,
}: {
  label?: string;
  /** Shown while empty: "Photos of the fault help the technician". */
  help?: string;
  items: AttachmentItem[];
  /** Required slots (ID front, ID back, Payslip): each empty one is a dashed tile with its label. */
  slots?: AttachmentSlot[];
  /** Free tags offered when adding ("Before", "After"). */
  tags?: string[];
  /** The input's accept list; also the allowed types. */
  accept?: string;
  maxFiles?: number;
  /** Bytes. */
  maxSize?: number;
  /** The page uploads (lib/media-upload); the strip validates type, size and count first. */
  onAdd: (files: File[], tag?: string) => void;
  onRemove: (id: string) => void;
  onRetry?: (id: string) => void;
  onCancel?: (id: string) => void;
  /** Offer "Take photo" (only where the device has a camera). */
  camera?: boolean;
  readOnly?: boolean;
  className?: string;
}) {
  const k = useKitText();
  const fileInput = React.useRef<HTMLInputElement>(null);
  const cameraInput = React.useRef<HTMLInputElement>(null);
  const [pendingTag, setPendingTag] = React.useState<string | undefined>();
  const [message, setMessage] = React.useState<string | null>(null);
  const [dragging, setDragging] = React.useState(false);
  const [viewing, setViewing] = React.useState<number | null>(null);

  const allowed = (file: File) =>
    accept
      .split(",")
      .map((entry) => entry.trim())
      .some((entry) => (entry.endsWith("/*") ? file.type.startsWith(entry.slice(0, -1)) : entry.startsWith(".") ? file.name.toLowerCase().endsWith(entry) : file.type === entry));

  const accept_ = (list: FileList | File[] | null, tag?: string) => {
    const files = Array.from(list ?? []);
    if (files.length === 0) return;
    if (items.length + files.length > maxFiles) return setMessage(k("attach.tooMany", { n: maxFiles }));
    const wrongType = files.find((file) => !allowed(file));
    if (wrongType) return setMessage(k("attach.wrongType"));
    const big = files.find((file) => file.size > maxSize);
    if (big) return setMessage(k("attach.tooLarge", { size: formatSize(maxSize) }));
    setMessage(null);
    onAdd(files, tag);
  };

  const openPicker = (tag?: string, source: "file" | "camera" = "file") => {
    setPendingTag(tag);
    (source === "camera" ? cameraInput : fileInput).current?.click();
  };

  const emptySlots = (slots ?? []).filter((slot) => !items.some((item) => item.tag === slot.tag));
  const preview = viewing !== null ? items[viewing] : undefined;
  const full = items.length >= maxFiles;

  return (
    <div
      data-slot="attachment-strip"
      data-readonly={readOnly || undefined}
      className={cn("space-y-2 rounded-xl p-1", dragging && "border border-dashed border-action bg-action-soft", className)}
      onDragOver={(event) => {
        if (readOnly) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        if (readOnly) return;
        event.preventDefault();
        setDragging(false);
        accept_(event.dataTransfer.files);
      }}
    >
      <div className="flex items-baseline justify-between gap-3">
        {label ? <p className="text-small font-medium">{label}</p> : <span />}
        <span className="text-caption tabular-nums text-ink-3">{k("attach.count", { n: items.length, max: maxFiles })}</span>
      </div>

      <div className="flex gap-2 overflow-x-auto pb-1 max-sm:snap-x">
        {items.map((item, index) => (
          <div key={item.id} className="group/tile relative w-[88px] shrink-0 max-sm:w-[72px] max-sm:snap-start">
            <PlainButton
              type="button"
              aria-label={item.name}
              disabled={item.state === "uploading"}
              onClick={() => (item.state === "failed" ? onRetry?.(item.id) : setViewing(index))}
              className={cn(
                "relative flex size-[88px] items-center justify-center overflow-hidden rounded-xl border bg-subtle outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft max-sm:size-[72px]",
                item.state === "failed" ? "border-status-danger" : "border-border",
              )}
              onKeyDown={(event: React.KeyboardEvent<HTMLElement>) => {
                if (event.key === "Delete" && !readOnly) onRemove(item.id);
              }}
            >
              {item.kind === "image" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={item.thumbUrl ?? item.url} alt="" className="size-full object-cover" />
              ) : (
                <span className="flex flex-col items-center gap-1 text-ink-2">
                  <FileText aria-hidden className="size-6" />
                  <span className="text-micro font-semibold">{extension(item.name)}</span>
                </span>
              )}
              {item.state === "uploading" ? (
                <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-background/80 text-caption">
                  <span role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((item.progress ?? 0) * 100)} className="size-6 animate-spin rounded-full border-2 border-action border-t-transparent motion-reduce:animate-none" />
                </span>
              ) : null}
              {item.state === "failed" ? (
                <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-background/80 text-caption text-status-danger-ink">
                  <CircleAlert aria-hidden className="size-5" />
                  {k("attach.retry")}
                </span>
              ) : null}
            </PlainButton>
            {item.state === "uploading" && onCancel ? (
              <Button variant="ghost" size="sm" className="mt-1 w-full" onClick={() => onCancel(item.id)}>
                {k("attach.cancel")}
              </Button>
            ) : (
              <p className="mt-1 line-clamp-2 text-caption text-ink-2">{item.kind === "file" ? item.name : (slots?.find((slot) => slot.tag === item.tag)?.label ?? item.tag ?? "")}</p>
            )}
            {!readOnly && item.state !== "uploading" ? (
              <PlainButton
                type="button"
                aria-label={k("attach.remove")}
                onClick={() => onRemove(item.id)}
                className="absolute -end-1 -top-1 flex size-6 items-center justify-center rounded-full bg-card text-ink-2 opacity-0 shadow-e1 outline-none focus-visible:opacity-100 group-focus-within/tile:opacity-100 group-hover/tile:opacity-100"
              >
                <X aria-hidden className="size-3.5" />
              </PlainButton>
            ) : null}
          </div>
        ))}

        {!readOnly
          ? emptySlots.map((slot) => (
              <PlainButton
                key={slot.tag}
                type="button"
                onClick={() => openPicker(slot.tag)}
                className="flex size-[88px] w-[88px] shrink-0 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-border-strong text-ink-3 outline-none hover:bg-subtle focus-visible:ring-[3px] focus-visible:ring-ring-soft max-sm:size-[72px] max-sm:w-[72px]"
              >
                <Plus aria-hidden className="size-5" />
                <span className="px-1 text-center text-caption leading-tight text-ink-2">{slot.label}</span>
                {slot.required ? <span className="text-micro">{k("attach.required")}</span> : null}
              </PlainButton>
            ))
          : null}

        {!readOnly && !full ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <PlainButton
                type="button"
                aria-label={k("attach.add")}
                className="flex size-[88px] w-[88px] shrink-0 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-border-strong text-ink-3 outline-none hover:bg-subtle focus-visible:ring-[3px] focus-visible:ring-ring-soft max-sm:size-[72px] max-sm:w-[72px]"
              >
                <Plus aria-hidden className="size-5" />
                <span className="text-caption">{k("attach.add")}</span>
              </PlainButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {camera ? <DropdownMenuItem onSelect={() => openPicker(undefined, "camera")}>{k("attach.takePhoto")}</DropdownMenuItem> : null}
              <DropdownMenuItem onSelect={() => openPicker()}>{k("attach.upload")}</DropdownMenuItem>
              {(tags ?? []).map((tag) => (
                <DropdownMenuItem key={tag} onSelect={() => openPicker(tag)}>
                  {k("attach.uploadTagged", { tag })}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      {items.length === 0 && help ? <p className="text-caption text-ink-3">{help}</p> : null}
      {message ? (
        <p role="alert" className="text-caption text-status-danger-ink">
          {message}
        </p>
      ) : null}

      <input ref={fileInput} type="file" hidden multiple accept={accept} onChange={(event) => (accept_(event.target.files, pendingTag), (event.target.value = ""))} />
      <input ref={cameraInput} type="file" hidden accept="image/*" capture="environment" onChange={(event) => (accept_(event.target.files, pendingTag), (event.target.value = ""))} />

      <Dialog open={preview !== undefined} onOpenChange={(open) => !open && setViewing(null)}>
        <DialogContent className="sm:max-w-[960px]">
          {preview ? (
            <>
              <DialogTitle className="truncate pe-8">{preview.name}</DialogTitle>
              <DialogDescription>
                {formatSize(preview.size)}
                {preview.addedBy ? ` · ${k("attach.addedBy", { name: preview.addedBy, time: preview.addedAt ?? "" })}` : ""}
              </DialogDescription>
              <div className="flex items-center justify-center rounded-xl bg-subtle p-2">
                {preview.kind === "image" ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={preview.url} alt={preview.name} className="max-h-[60vh] max-w-full object-contain" />
                ) : (
                  <a href={preview.url} target="_blank" rel="noreferrer" className="p-8 text-action-ink underline-offset-4 hover:underline">
                    {preview.name}
                  </a>
                )}
              </div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex gap-1">
                  <Button variant="secondary" size="sm" disabled={viewing === 0} onClick={() => setViewing((index) => Math.max(0, (index ?? 0) - 1))} aria-label={k("attach.previous")}>
                    <ChevronLeft aria-hidden />
                  </Button>
                  <Button variant="secondary" size="sm" disabled={viewing === items.length - 1} onClick={() => setViewing((index) => Math.min(items.length - 1, (index ?? 0) + 1))} aria-label={k("attach.next")}>
                    <ChevronRight aria-hidden />
                  </Button>
                </div>
                <div className="flex gap-2">
                  <Button variant="secondary" asChild>
                    <a href={preview.url} download={preview.name}>
                      {k("attach.download")}
                    </a>
                  </Button>
                  {!readOnly ? (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        onRemove(preview.id);
                        setViewing(null);
                      }}
                    >
                      {k("attach.remove")}
                    </Button>
                  ) : null}
                </div>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

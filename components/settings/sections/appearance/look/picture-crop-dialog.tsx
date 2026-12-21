"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { Slider } from "@/components/ui/slider";
import {
  PAN_STEP,
  PAN_STEP_LARGE,
  MIN_ZOOM,
  centredView,
  clampView,
  encodeWithin,
  extensionOf,
  isTooSmall,
  maxZoomOf,
  outputSize,
  pannedView,
  pixelsHaveAlpha,
  regionOf,
  withFallback,
  type CropView,
  type PictureSpec,
  type Size,
} from "./picture-crop";

/** The frame's most generous size on screen: wide frames fill the dialog, tall ones stop at this height. */
const FRAME_MAX_WIDTH = 560;
const FRAME_MAX_HEIGHT = 340;
/** How much of the picture shows around the frame, to pan by: a margin on every side. */
const CONTEXT = 48;

type Decoded = { source: CanvasImageSource; size: Size; url: string };
type Stage = { kind: "loading" } | { kind: "unreadable" } | { kind: "tooSmall"; size: Size } | { kind: "ready"; image: Decoded } | { kind: "encoding"; image: Decoded } | { kind: "tooLarge"; image: Decoded };

/** Decodes the file the way the browser shows it (the EXIF turn applied), or null when it is no picture the browser reads. */
async function decode(file: File): Promise<Decoded | null> {
  const url = URL.createObjectURL(file);
  try {
    if (typeof createImageBitmap === "function") {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { source: bitmap, size: { width: bitmap.width, height: bitmap.height }, url };
    }
    const image = new Image();
    image.src = url;
    await image.decode();
    return { source: image, size: { width: image.naturalWidth, height: image.naturalHeight }, url };
  } catch {
    URL.revokeObjectURL(url);
    return null;
  }
}

/** The canvas as `type`, or null when the browser answered another type (a canvas that cannot encode WebP hands back a PNG). */
const toBlobOf = (canvas: HTMLCanvasElement, type: "image/webp" | "image/jpeg" | "image/png", quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob((blob) => resolve(blob && blob.type === type ? blob : null), type, quality));

/** Draws a region of the source at `size` in a canvas; `flat` paints white under it first (a JPEG has no transparency). */
function draw(source: CanvasImageSource, region: { x: number; y: number; width: number; height: number }, size: Size, flat = false): HTMLCanvasElement | null {
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  if (flat) {
    context.fillStyle = "white";
    context.fillRect(0, 0, size.width, size.height);
  }
  context.drawImage(source, region.x, region.y, region.width, region.height, 0, 0, size.width, size.height);
  return canvas;
}

/**
 * The crop dialog: a fixed frame in the place's ratio over the picture; drag to pan, the slider zooms from 1 to 4
 * times, the arrow keys pan 8 px (Shift 32). A picture smaller than the place's minimum is refused before it is cropped. The
 * output is WebP at 0.82, then 0.7, then scaled toward the minimum until it fits the place's limit (picture-crop.ts).
 * "Use without cropping" hands the file back as it was chosen: a logo is rarely the shape of its frame.
 */
export function PictureCropDialog({
  file,
  spec,
  title,
  name,
  onCancel,
  onDone,
  onSkip,
}: {
  file: File | null;
  spec: PictureSpec;
  /** The place the picture is for, in words ("Logo"). */
  title: string;
  /** The cropped file's name, without its extension. */
  name: string;
  onCancel: () => void;
  onDone: (picture: File) => void;
  /** The picture as chosen, uncropped. */
  onSkip: (picture: File) => void;
}) {
  return (
    <Dialog open={file !== null} onOpenChange={(open) => !open && onCancel()}>
      {file ? <CropBody key={`${file.name}-${file.size}-${file.lastModified}`} file={file} spec={spec} title={title} name={name} onCancel={onCancel} onDone={onDone} onSkip={onSkip} /> : null}
    </Dialog>
  );
}

function CropBody({ file, spec, title, name, onCancel, onDone, onSkip }: { file: File; spec: PictureSpec; title: string; name: string; onCancel: () => void; onDone: (picture: File) => void; onSkip: (picture: File) => void }) {
  const t = useTranslations("admin.branding.look");
  const [stage, setStage] = useState<Stage>({ kind: "loading" });
  const [view, setView] = useState<CropView | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    let live = true;
    void decode(file).then((image) => {
      if (!live) {
        if (image) URL.revokeObjectURL(image.url);
        return;
      }
      if (!image) return setStage({ kind: "unreadable" });
      urlRef.current = image.url;
      if (isTooSmall(image.size, spec)) {
        URL.revokeObjectURL(image.url);
        urlRef.current = null;
        return setStage({ kind: "tooSmall", size: image.size });
      }
      setView(centredView(image.size));
      setStage({ kind: "ready", image });
    });
    return () => {
      live = false;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    };
  }, [file, spec]);

  const image = stage.kind === "ready" || stage.kind === "encoding" || stage.kind === "tooLarge" ? stage.image : null;
  const frame: Size = (() => {
    const width = Math.min(FRAME_MAX_WIDTH, FRAME_MAX_HEIGHT * spec.ratio);
    return { width, height: width / spec.ratio };
  })();

  const change = (next: CropView) => image && setView(clampView(image.size, spec, next));

  const onKey = (event: KeyboardEvent) => {
    if (!image || !view) return;
    const step = event.shiftKey ? PAN_STEP_LARGE : PAN_STEP;
    const moves: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    setView(pannedView(image.size, spec, view, frame, move[0], move[1]));
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!image) return;
    drag.current = { x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!image || !view || !drag.current) return;
    const dx = event.clientX - drag.current.x;
    const dy = event.clientY - drag.current.y;
    drag.current = { x: event.clientX, y: event.clientY };
    setView(pannedView(image.size, spec, view, frame, dx, dy));
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  const use = async () => {
    if (!image || !view) return;
    setStage({ kind: "encoding", image });
    const region = regionOf(image.size, spec.ratio, view);
    // A see-through picture (a logo with no background) is never flattened: where WebP is missing it is a PNG.
    const sample = draw(image.source, region, { width: 48, height: Math.max(1, Math.round(48 / spec.ratio)) });
    const transparent = sample ? pixelsHaveAlpha(sample.getContext("2d")?.getImageData(0, 0, sample.width, sample.height).data ?? []) : false;
    // WebP; JPEG (PNG when see-through) where the browser cannot make a WebP.
    const encodeAs = (size: Size, quality: number) =>
      withFallback(
        async (s, q) => {
          const canvas = draw(image.source, region, s);
          return canvas ? toBlobOf(canvas, "image/webp", q) : null;
        },
        async (s, q) => {
          const canvas = draw(image.source, region, s, !transparent);
          return canvas ? toBlobOf(canvas, transparent ? "image/png" : "image/jpeg", q) : null;
        },
      )(size, quality);
    const result = await encodeWithin(outputSize(region, spec), spec, (size, quality) => encodeAs(size, quality));
    if (!result.ok) return setStage(result.reason === "tooLarge" ? { kind: "tooLarge", image } : { kind: "unreadable" });
    onDone(new File([result.blob], `${name}.${extensionOf(result.blob)}`, { type: result.blob.type }));
  };

  const scale = image && view ? frame.width / (regionOf(image.size, spec.ratio, view).width) : 1;
  const zoomMax = image ? maxZoomOf(image.size, spec) : MIN_ZOOM;
  const encoding = stage.kind === "encoding";
  // A picture that cannot be used (unreadable, too small, too large) leaves nothing to press: the button says why it waits.
  const blocked = stage.kind === "unreadable" || stage.kind === "tooSmall" || stage.kind === "tooLarge";

  return (
    <DialogContent className="sm:max-w-[720px]">
      <DialogHeader>
        <DialogTitle>{t("crop.title", { place: title })}</DialogTitle>
        <DialogDescription>{t("crop.hint", { width: spec.minWidth, height: Math.round(spec.minWidth / spec.ratio) })}</DialogDescription>
      </DialogHeader>

      <div className={cn("flex flex-col items-center gap-4", !blocked && "min-h-40")}>
        {stage.kind === "loading" ? <Skeleton className="w-full" style={{ height: frame.height }} /> : null}
        {stage.kind === "unreadable" ? <p role="alert" className="text-body text-status-danger">{t("picture.unreadable")}</p> : null}
        {stage.kind === "tooSmall" ? (
          <p role="alert" className="text-body text-status-danger">{t("picture.tooSmall", { width: spec.minWidth, height: Math.round(spec.minWidth / spec.ratio), have: `${stage.size.width} × ${stage.size.height}` })}</p>
        ) : null}
        {stage.kind === "tooLarge" ? <p role="alert" className="text-body text-status-danger">{t("picture.tooLarge")}</p> : null}
        {image && view ? (
          <>
            <div
              role="group"
              tabIndex={0}
              aria-label={t("crop.frameLabel")}
              aria-describedby="look-crop-keys"
              onKeyDown={onKey}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              className="relative touch-none cursor-grab overflow-hidden rounded-card border border-border-strong bg-muted outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft active:cursor-grabbing"
              style={{ width: frame.width + 2 * CONTEXT, height: frame.height + 2 * CONTEXT }}
            >
              {/* The whole picture, to pan by, under a scrim; the frame is what is kept. */}
              {/* eslint-disable-next-line @next/next/no-img-element -- the person's own file, shown under a frame */}
              <img
                src={image.url}
                alt=""
                draggable={false}
                className="pointer-events-none absolute max-w-none select-none"
                style={{ width: image.size.width * scale, height: image.size.height * scale, left: CONTEXT + frame.width / 2 - view.centre.x * scale, top: CONTEXT + frame.height / 2 - view.centre.y * scale }}
              />
              <span
                aria-hidden
                data-testid="crop-frame"
                className="pointer-events-none absolute border-2 border-white ring-1 ring-black/30"
                style={{ left: CONTEXT, top: CONTEXT, width: frame.width, height: frame.height, boxShadow: "0 0 0 100vmax var(--scrim)" }}
              />
            </div>
            <p id="look-crop-keys" className="text-caption text-ink-3">{t("crop.keys")}</p>
            <div className="flex w-full max-w-xs items-center gap-3">
              <span className="text-caption text-ink-2" id="look-crop-zoom">{t("crop.zoom")}</span>
              <Slider
                aria-labelledby="look-crop-zoom"
                min={MIN_ZOOM}
                max={zoomMax}
                step={0.05}
                value={[view.zoom]}
                disabled={zoomMax <= MIN_ZOOM || encoding}
                onValueChange={([zoom]) => zoom !== undefined && change({ zoom, centre: view.centre })}
              />
            </div>
          </>
        ) : null}
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={encoding}>
          {t("crop.cancel")}
        </Button>
        <Button type="button" variant="ghost" onClick={() => onSkip(file)} disabled={encoding}>
          {t("crop.skip")}
        </Button>
        {blocked ? (
          <p id="look-crop-why" className="me-auto text-caption text-ink-3">
            {t("crop.cannotUse")}
          </p>
        ) : null}
        <Button type="button" onClick={() => void use()} disabled={!image || encoding || blocked} aria-describedby={blocked ? "look-crop-why" : undefined}>
          {encoding ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
          {t("crop.use")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

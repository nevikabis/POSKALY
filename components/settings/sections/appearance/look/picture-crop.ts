/** A picture's place: its shape and the least and most it is cut to. */
export interface PictureSpec {
  /** Width over height of the frame. */
  ratio: number;
  minWidth: number;
  /** The widest the saved copy is cut, to keep files small. */
  maxWidth: number;
  /** The most the saved copy may weigh. */
  maxBytes: number;
}

/**
 * The picture crop's arithmetic and encoding plan, apart from the dialog that draws it, so a test can hold it
 * to the rules without a canvas: the frame is fixed in the place's ratio over the image; the picture is panned and zoomed
 * under it; the output is the frame's content, WebP, stepped down in quality and then in size until it fits the place's limit.
 */

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;
/** Arrow keys pan this many frame pixels; with Shift, the larger step. */
export const PAN_STEP = 8;
export const PAN_STEP_LARGE = 32;
/** The qualities tried, best first (WebP 0.82, then 0.7). */
export const QUALITIES = [0.82, 0.7] as const;
/** The crop is kept a little under the place's limit: the upload may re-encode once more. */
export const targetBytes = (spec: Pick<PictureSpec, "maxBytes">) => Math.floor(spec.maxBytes * 0.94);

export interface Size {
  width: number;
  height: number;
}

/** The largest region of the image the frame can show at zoom 1: the image covers the frame, so one side fits exactly. */
export function coverRegion(image: Size, ratio: number): Size {
  const width = Math.min(image.width, image.height * ratio);
  return { width, height: width / ratio };
}

/** A source too small for its place is refused before cropping: its covered region must hold the place's minimum width. */
export function isTooSmall(image: Size, spec: PictureSpec): boolean {
  return coverRegion(image, spec.ratio).width < spec.minWidth - 0.5;
}

/** The most the picture may be zoomed: 4×, and never so far that the region left holds fewer pixels than the place's minimum. */
export function maxZoomOf(image: Size, spec: PictureSpec): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, coverRegion(image, spec.ratio).width / spec.minWidth));
}

/** Where the picture is under the frame: the zoom and the image point (in image pixels) at the frame's centre. */
export interface CropView {
  zoom: number;
  centre: { x: number; y: number };
}

export function centredView(image: Size): CropView {
  return { zoom: MIN_ZOOM, centre: { x: image.width / 2, y: image.height / 2 } };
}

/** The region of the image the frame shows, in image pixels. */
export function regionOf(image: Size, ratio: number, view: CropView): { x: number; y: number; width: number; height: number } {
  const cover = coverRegion(image, ratio);
  const width = cover.width / view.zoom;
  const height = cover.height / view.zoom;
  return { x: view.centre.x - width / 2, y: view.centre.y - height / 2, width, height };
}

/** The view with its zoom held to its limits and the centre kept so the region never leaves the image. */
export function clampView(image: Size, spec: PictureSpec, view: CropView): CropView {
  const zoom = Math.min(maxZoomOf(image, spec), Math.max(MIN_ZOOM, view.zoom));
  const { width, height } = regionOf(image, spec.ratio, { zoom, centre: view.centre });
  const x = Math.min(image.width - width / 2, Math.max(width / 2, view.centre.x));
  const y = Math.min(image.height - height / 2, Math.max(height / 2, view.centre.y));
  return { zoom, centre: { x, y } };
}

/** The view after dragging the picture `dx`, `dy` frame pixels (the picture follows the pointer, so the centre moves the other way). */
export function pannedView(image: Size, spec: PictureSpec, view: CropView, frame: Size, dx: number, dy: number): CropView {
  const region = regionOf(image, spec.ratio, view);
  const perPixel = region.width / frame.width;
  return clampView(image, spec, { zoom: view.zoom, centre: { x: view.centre.x - dx * perPixel, y: view.centre.y - dy * perPixel } });
}

/** The size the cropped region is drawn at: its own pixels, held between the place's minimum and its widest, in the frame's ratio. */
export function outputSize(region: Size, spec: PictureSpec): Size {
  const width = Math.round(Math.min(spec.maxWidth, Math.max(spec.minWidth, region.width)));
  return { width, height: Math.round(width / spec.ratio) };
}

/** Whether any pixel is see-through (RGBA bytes, as a canvas gives them): a picture that is must not be flattened onto a colour. */
export function pixelsHaveAlpha(rgba: ArrayLike<number>): boolean {
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i]! < 250) return true;
  return false;
}

/**
 * An encoder that asks `fallback` where `primary` cannot make its format: a browser whose canvas cannot encode WebP (Safari
 * before 17) answers PNG for it, which the dialog's encoder reports as null. The upload takes any image within its limit, so the
 * picture is saved in another format then (JPEG, or PNG where the picture is see-through), rather than refused as unreadable.
 */
export function withFallback(primary: Encoder, fallback: Encoder): Encoder {
  return async (size, quality) => (await primary(size, quality)) ?? fallback(size, quality);
}

/** The file extension of a crop's blob: what it is, not what it was asked to be. */
export function extensionOf(blob: Blob): "webp" | "jpg" | "png" {
  return blob.type === "image/jpeg" ? "jpg" : blob.type === "image/png" ? "png" : "webp";
}

export type EncodeResult = { ok: true; blob: Blob; size: Size } | { ok: false; reason: "tooLarge" | "encoder" };

/** Encodes the crop at a size and quality; null when the browser could not make a WebP. */
export type Encoder = (size: Size, quality: number) => Promise<Blob | null>;

/**
 * The steps that bring a crop under the limit: each size at 0.82, then 0.7; and when still too large, the size scaled
 * down by a sixth toward the place's minimum, never below it. `tooLarge` when even the minimum at 0.7 is over.
 */
export async function encodeWithin(start: Size, spec: PictureSpec, encode: Encoder, limit = targetBytes(spec)): Promise<EncodeResult> {
  let size = start;
  for (;;) {
    for (const quality of QUALITIES) {
      const blob = await encode(size, quality);
      if (!blob) return { ok: false, reason: "encoder" };
      if (blob.size <= limit) return { ok: true, blob, size };
    }
    if (size.width <= spec.minWidth) return { ok: false, reason: "tooLarge" };
    const width = Math.max(spec.minWidth, Math.floor((size.width * 5) / 6));
    size = { width, height: Math.round(width / spec.ratio) };
  }
}


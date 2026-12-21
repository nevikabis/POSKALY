import { findPage } from "./page-finder";
import { canvasToJpeg, DocumentFileError, fitted } from "./picture";
import { drawRows, enhance, planPage, type Pixels, type Quad } from "./scan-math";

/**
 * POS-167 (D-872): the browser's side of a scan: a photo to pixels and back to a JPEG. The maths is in scan-math.ts and
 * page-finder.ts (pure, tested); here are the canvas, the decoding, and the cutting of the work into groups of rows so a phone's
 * screen keeps drawing while a page is straightened. Every canvas is made small again when done: a phone's browser holds only so
 * many of them.
 */

const FIND_SIDE = 800;
const SCAN_QUALITY = 0.88;
/** About this many pixels are straightened before the screen is given a turn. */
const PIXELS_PER_TURN = 400_000;

export interface ScannedPage {
  blob: Blob;
  width: number;
  height: number;
}

async function pixelsOf(photo: Blob, longest: number): Promise<Pixels> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(photo, { imageOrientation: "from-image" });
  } catch {
    throw new DocumentFileError("unreadable");
  }
  const canvas = document.createElement("canvas");
  try {
    Object.assign(canvas, fitted(bitmap.width, bitmap.height, longest));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new DocumentFileError("unreadable");
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
    return { data, width, height };
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

/** The page's four corners in a photo (fractions of it), or null when its edges cannot be told from the table. */
export async function findPageIn(photo: Blob): Promise<Quad | null> {
  return findPage(await pixelsOf(photo, FIND_SIDE));
}

/** Lets the screen draw and the fingers move between two groups of rows. */
const giveScreenATurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** The page inside `corners` (fractions of the photo): straightened, its tones stretched, its colours kept, as a JPEG. */
export async function scanPage(photo: Blob, corners: Quad): Promise<ScannedPage> {
  const source = await pixelsOf(photo, 2400);
  const plan = planPage(source, corners);
  if (!plan) throw new DocumentFileError("unreadable");
  const rows = Math.max(8, Math.floor(PIXELS_PER_TURN / plan.width));
  for (let from = 0; from < plan.height; from += rows) {
    drawRows(source, plan, from, Math.min(plan.height, from + rows));
    await giveScreenATurn();
  }
  const flat = enhance({ data: plan.out, width: plan.width, height: plan.height });
  const canvas = document.createElement("canvas");
  try {
    canvas.width = flat.width;
    canvas.height = flat.height;
    const context = canvas.getContext("2d");
    if (!context) throw new DocumentFileError("unreadable");
    context.putImageData(new ImageData(flat.data as Uint8ClampedArray<ArrayBuffer>, flat.width, flat.height), 0, 0);
    return { blob: await canvasToJpeg(canvas, SCAN_QUALITY), width: flat.width, height: flat.height };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

/** The page a quarter turn clockwise (an ID photographed sideways), as a JPEG. */
export async function turnPage(page: Blob): Promise<ScannedPage> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(page, { imageOrientation: "from-image" });
  } catch {
    throw new DocumentFileError("unreadable");
  }
  const canvas = document.createElement("canvas");
  try {
    const { width, height } = bitmap;
    canvas.width = height;
    canvas.height = width;
    const context = canvas.getContext("2d");
    if (!context) throw new DocumentFileError("unreadable");
    context.translate(height, 0);
    context.rotate(Math.PI / 2);
    context.drawImage(bitmap, 0, 0);
    return { blob: await canvasToJpeg(canvas, SCAN_QUALITY), width: height, height: width };
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

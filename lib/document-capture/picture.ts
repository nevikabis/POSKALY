/**
 * POS-167 (D-872), from POS-100 (D-831): a paper on its way to the API, in the browser. A photo is made small enough to send over
 * a phone's connection and still readable (its longer side at most 2400 px, a JPEG, never a PNG); a PDF goes as it is. Whatever
 * leaves here is at most 10 MB. The API checks everything again.
 */

import { DOCUMENT_ACCEPT, DOCUMENT_MAX_BYTES, JPEG_QUALITY, LONGEST_SIDE } from "./limits";

export type FileProblem = "type" | "size" | "unreadable";

export class DocumentFileError extends Error {
  constructor(readonly problem: FileProblem) {
    super(problem);
    this.name = "DocumentFileError";
  }
}

/** The size a picture is drawn at: never larger than it is. */
export function fitted(width: number, height: number, longest = LONGEST_SIDE): { width: number; height: number } {
  const scale = Math.min(1, longest / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** A file's name with its ending changed (`id.png` becomes `id.jpg`); a name without one gets it. */
export function renamedWith(name: string, ending: string): string {
  return name.replace(/\.[A-Za-z0-9]{1,5}$/, "") + ending;
}

export function fileToDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new DocumentFileError("unreadable"));
    reader.readAsDataURL(blob);
  });
}

/** A canvas as a JPEG. */
export function canvasToJpeg(canvas: HTMLCanvasElement, quality = JPEG_QUALITY): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new DocumentFileError("unreadable"))), "image/jpeg", quality));
}

/** A frame of the camera or a picture, as a JPEG of the size sent. */
export function drawJpeg(source: CanvasImageSource, width: number, height: number): Promise<Blob> {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, fitted(width, height));
  const context = canvas.getContext("2d");
  if (!context) return Promise.reject(new DocumentFileError("unreadable"));
  // A transparent PNG would turn black as a JPEG.
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvasToJpeg(canvas);
}

/** The file to send: a PDF as it is, a picture as a JPEG of at most 2400 px; a type, a size or a picture not accepted throws a `DocumentFileError`. */
export async function readyFile(file: File): Promise<File> {
  if (!DOCUMENT_ACCEPT.split(",").includes(file.type)) throw new DocumentFileError("type");
  if (file.type === "application/pdf") {
    if (file.size > DOCUMENT_MAX_BYTES) throw new DocumentFileError("size");
    return file;
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new DocumentFileError("unreadable");
  }
  try {
    const jpeg = await drawJpeg(bitmap, bitmap.width, bitmap.height);
    if (jpeg.size > DOCUMENT_MAX_BYTES) throw new DocumentFileError("size");
    return new File([jpeg], renamedWith(file.name, ".jpg"), { type: "image/jpeg" });
  } finally {
    bitmap.close();
  }
}

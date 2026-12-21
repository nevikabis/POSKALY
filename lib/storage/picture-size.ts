/**
 * The width and height of a PNG, JPEG, GIF or WebP, read from the picture's own header, without decoding it. The
 * SVG sanitizer uses it to weigh and bound the pictures an SVG embeds: a few kilobytes of PNG can say "20000 x 20000"
 * and cost a renderer gigabytes of memory to unpack. Pure: no I/O.
 */

export type PictureType = "png" | "jpeg" | "gif" | "webp";

export interface PictureSize {
  width: number;
  height: number;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Whether the bytes start as the picture type says (the check that the file is what it claims to be). */
export function startsAsPicture(type: PictureType, bytes: Buffer): boolean {
  switch (type) {
    case "png":
      return bytes.subarray(0, 8).equals(PNG_SIGNATURE);
    case "jpeg":
      return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "gif":
      return bytes.toString("latin1", 0, 4) === "GIF8";
    case "webp":
      return bytes.length >= 12 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP";
  }
}

function pngSize(bytes: Buffer): PictureSize | null {
  // The signature, then the IHDR chunk: its length (4), its name (4), width (4), height (4).
  if (bytes.length < 24 || bytes.toString("latin1", 12, 16) !== "IHDR") return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function gifSize(bytes: Buffer): PictureSize | null {
  // "GIF89a", then the logical screen's width and height, little-endian 16 bit.
  if (bytes.length < 10) return null;
  return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
}

/** Marker bytes after 0xFF that carry a frame's size (SOF0-SOF15), which are not the tables (DHT 0xC4, DAC 0xCC) or JPG (0xC8). */
const isFrameMarker = (marker: number) => marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

function jpegSize(bytes: Buffer): PictureSize | null {
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    // Padding, and markers that stand alone with no length (TEM, RSTn, SOI, EOI).
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      at += 2;
      continue;
    }
    if (isFrameMarker(marker)) {
      if (at + 9 > bytes.length) return null;
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    }
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  return null;
}

function webpSize(bytes: Buffer): PictureSize | null {
  if (bytes.length < 30) return null;
  switch (bytes.toString("latin1", 12, 16)) {
    case "VP8 ":
      // Lossy: a frame tag, the start code 9d 01 2a, then two 14 bit sizes.
      if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
      return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
    case "VP8L": {
      // Lossless: the signature 0x2f, then two 14 bit sizes, each less one, packed together.
      if (bytes[20] !== 0x2f) return null;
      const bits = bytes.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    case "VP8X":
      // Extended: the canvas's sizes, each less one, 24 bit.
      return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
    default:
      return null;
  }
}

/** The picture's size, or null when its header cannot be read (a file that claims a type and does not keep to it). */
export function pictureSize(type: PictureType, bytes: Buffer): PictureSize | null {
  switch (type) {
    case "png":
      return pngSize(bytes);
    case "jpeg":
      return jpegSize(bytes);
    case "gif":
      return gifSize(bytes);
    case "webp":
      return webpSize(bytes);
  }
}

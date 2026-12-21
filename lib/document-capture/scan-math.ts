/**
 * POS-167 (D-872): the pure part of a document scan: the four corners of a page, the projective warp that makes it a rectangle, and
 * the contrast stretch that keeps its colours. No canvas here, so it runs (and is tested) without a browser. Corners are fractions
 * of the picture (0 to 1), so they do not depend on the size the picture is shown at. The idea of the warp is the model's
 * (desk-school-erp's scan-math); the loops, the colour and the finding of the page's edges (page-finder.ts) are this app's.
 */

import { LONGEST_SIDE } from "./limits";

export interface Point {
  x: number;
  y: number;
}

/** Top left, top right, bottom right, bottom left, as seen on the picture. */
export type Quad = [Point, Point, Point, Point];

export interface Pixels {
  /** RGBA, row by row. */
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** The longest side of a scanned page, in pixels: the same as any picture sent. */
export const MAX_SIDE = LONGEST_SIDE;

/** The page's corners when none were found: the picture's edges, drawn in a little. */
export function defaultQuad(inset = 0.04): Quad {
  const a = inset;
  const b = 1 - inset;
  return [
    { x: a, y: a },
    { x: b, y: a },
    { x: b, y: b },
    { x: a, y: b },
  ];
}

const cross = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);

/** True when the four corners make one convex four-sided shape (no crossing, no fold), turning clockwise on the screen. */
export function isConvexQuad(quad: Quad): boolean {
  return quad.every((_, at) => cross(quad[at]!, quad[(at + 1) % 4]!, quad[(at + 2) % 4]!) > 1e-9);
}

export const clampUnit = (value: number) => Math.min(1, Math.max(0, value));

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** The size of the flat page, from the corners in pixels; its long side is at most `MAX_SIDE`. */
export function outputSize(quad: Quad): { width: number; height: number } {
  const width = Math.max(distance(quad[0], quad[1]), distance(quad[3], quad[2]));
  const height = Math.max(distance(quad[0], quad[3]), distance(quad[1], quad[2]));
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Solves A·x = b by Gaussian elimination with pivoting; null when A is singular. */
function solve(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  const m = a.map((row, at) => [...row, b[at]!]);
  for (let column = 0; column < n; column++) {
    let pivot = column;
    for (let row = column + 1; row < n; row++) if (Math.abs(m[row]![column]!) > Math.abs(m[pivot]![column]!)) pivot = row;
    if (Math.abs(m[pivot]![column]!) < 1e-10) return null;
    [m[column], m[pivot]] = [m[pivot]!, m[column]!];
    for (let row = column + 1; row < n; row++) {
      const factor = m[row]![column]! / m[column]![column]!;
      for (let at = column; at <= n; at++) m[row]![at]! -= factor * m[column]![at]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    let sum = m[row]![n]!;
    for (let at = row + 1; at < n; at++) sum -= m[row]![at]! * x[at]!;
    x[row] = sum / m[row]![row]!;
  }
  return x;
}

/**
 * The map from a point of the flat page (0..width, 0..height) to the point of the photo it came from:
 * x = (h0·u + h1·v + h2) / (h6·u + h7·v + 1), y = (h3·u + h4·v + h5) / (the same). `source` is in pixels. Null when the corners are degenerate.
 */
export function pageToPhoto(source: Quad, width: number, height: number): number[] | null {
  const flat: Point[] = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];
  const a: number[][] = [];
  const b: number[] = [];
  flat.forEach(({ x: u, y: v }, at) => {
    const { x, y } = source[at]!;
    a.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);
    b.push(x);
    a.push([0, 0, 0, u, v, 1, -u * y, -v * y]);
    b.push(y);
  });
  return solve(a, b);
}

/** A page ready to be drawn row by row: its size, its flat RGBA buffer and the map back to the photo. */
export interface PagePlan {
  width: number;
  height: number;
  map: number[];
  out: Uint8ClampedArray;
}

/** The plan for the page inside `corners` (fractions of the photo); null when the corners do not make a page. */
export function planPage(source: Pixels, corners: Quad): PagePlan | null {
  if (!isConvexQuad(corners)) return null;
  const inPixels = corners.map((point) => ({ x: point.x * source.width, y: point.y * source.height })) as Quad;
  const { width, height } = outputSize(inPixels);
  const map = pageToPhoto(inPixels, width, height);
  if (!map) return null;
  return { width, height, map, out: new Uint8ClampedArray(width * height * 4) };
}

/**
 * Draws rows `from` up to `to` of the flat page: each pixel is read from the photo by the inverse map with bilinear sampling. The map
 * is walked along a row by adding its steps (one division a pixel, no function calls, no allocations), so a page of 4 million pixels
 * is a few hundred milliseconds of work, and a caller may cut it into row groups to let the screen breathe.
 */
export function drawRows(source: Pixels, plan: PagePlan, from: number, to: number): void {
  const { width, map, out } = plan;
  const { data, width: sourceWidth } = source;
  const maxX = sourceWidth - 1;
  const maxY = source.height - 1;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = map as [number, number, number, number, number, number, number, number];
  for (let v = from; v < to; v++) {
    const rowV = v + 0.5;
    let numeratorX = h0 * 0.5 + h1 * rowV + h2;
    let numeratorY = h3 * 0.5 + h4 * rowV + h5;
    let scale = h6 * 0.5 + h7 * rowV + 1;
    let at = v * width * 4;
    for (let u = 0; u < width; u++, at += 4) {
      const inverse = 1 / scale;
      let x = numeratorX * inverse - 0.5;
      let y = numeratorY * inverse - 0.5;
      numeratorX += h0;
      numeratorY += h3;
      scale += h6;
      if (x < 0) x = 0;
      else if (x > maxX) x = maxX;
      if (y < 0) y = 0;
      else if (y > maxY) y = maxY;
      const x0 = x | 0;
      const y0 = y | 0;
      const x1 = x0 < maxX ? x0 + 1 : x0;
      const y1 = y0 < maxY ? y0 + 1 : y0;
      const fx = x - x0;
      const fy = y - y0;
      const topLeft = (y0 * sourceWidth + x0) * 4;
      const topRight = (y0 * sourceWidth + x1) * 4;
      const bottomLeft = (y1 * sourceWidth + x0) * 4;
      const bottomRight = (y1 * sourceWidth + x1) * 4;
      const wTopLeft = (1 - fx) * (1 - fy);
      const wTopRight = fx * (1 - fy);
      const wBottomLeft = (1 - fx) * fy;
      const wBottomRight = fx * fy;
      out[at] = data[topLeft]! * wTopLeft + data[topRight]! * wTopRight + data[bottomLeft]! * wBottomLeft + data[bottomRight]! * wBottomRight;
      out[at + 1] = data[topLeft + 1]! * wTopLeft + data[topRight + 1]! * wTopRight + data[bottomLeft + 1]! * wBottomLeft + data[bottomRight + 1]! * wBottomRight;
      out[at + 2] = data[topLeft + 2]! * wTopLeft + data[topRight + 2]! * wTopRight + data[bottomLeft + 2]! * wBottomLeft + data[bottomRight + 2]! * wBottomRight;
      out[at + 3] = 255;
    }
  }
}

/** The page inside `corners` as a flat RGBA picture; null when the corners do not make a page. */
export function warp(source: Pixels, corners: Quad): Pixels | null {
  const plan = planPage(source, corners);
  if (!plan) return null;
  drawRows(source, plan, 0, plan.height);
  return { data: plan.out, width: plan.width, height: plan.height };
}

/** Where a page of paper ends in the brightness scale: the lightest 8% of the pixels count as paper. */
const PAPER_SHARE = 0.92;
const BLACK_SHARE = 0.005;
/** A dim photo is brightened up to three times, and a dark picture (no paper in it) never up to white. */
const MIN_PAPER_LEVEL = 85;

/**
 * Stretches the tones so the paper reads white and the ink dark, the same way for the three colours: a stamp stays red, an ID's photo
 * keeps its skin. Changes the pixels in place.
 */
export function enhance(pixels: Pixels): Pixels {
  const { data } = pixels;
  const count = pixels.width * pixels.height;
  const histogram = new Uint32Array(256);
  for (let at = 0; at < count * 4; at += 4) histogram[(data[at]! * 77 + data[at + 1]! * 150 + data[at + 2]! * 29) >> 8]! += 1;
  const level = (share: number) => {
    let seen = 0;
    for (let tone = 0; tone < 256; tone++) {
      seen += histogram[tone]!;
      if (seen >= share * count) return tone;
    }
    return 255;
  };
  const high = Math.max(MIN_PAPER_LEVEL, level(PAPER_SHARE));
  const low = Math.min(level(BLACK_SHARE), high * 0.5);
  const lookup = new Uint8ClampedArray(256);
  for (let tone = 0; tone < 256; tone++) lookup[tone] = ((tone - low) / (high - low)) * 255;
  for (let at = 0; at < count * 4; at += 4) {
    data[at] = lookup[data[at]!]!;
    data[at + 1] = lookup[data[at + 1]!]!;
    data[at + 2] = lookup[data[at + 2]!]!;
  }
  return pixels;
}

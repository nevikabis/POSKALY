import { isConvexQuad, type Pixels, type Point, type Quad } from "./scan-math";

/**
 * POS-167 (D-872): where a sheet of paper or a card lies in a photo. Pure, without a canvas: the photo is shrunk to about 200 px,
 * the table's colour is read from the picture's own border, the table is flooded in from the border (what the flood cannot reach is
 * the page, ink and photo on it included), the biggest such piece is taken, and its four farthest-apart corners are the answer.
 * It says `null` rather than guess: no table colour to read, nothing standing out, a piece that is small, nearly the whole picture,
 * not convex (a hand holds the page) or not close to a four-sided shape (a cup, two sheets side by side).
 *
 * Corners come back as fractions of the picture, top left first and clockwise on the screen, ready for `warp`.
 */

/** The side the photo is looked at in: sharp enough for a page's edge to be one or two steps, small enough to be a few milliseconds. */
const WORK_SIDE = 200;
/** The piece found must be this much of the picture, and not nearly all of it. */
const MIN_SHARE = 0.12;
const MAX_SHARE = 0.97;
/** A convex piece fills this much of its hull, and its four corners this much of the piece. */
const MIN_SOLIDITY = 0.9;
const MIN_FIT = 0.88;
/** The table must have a clear colour: this much of the border is alike. */
const MIN_BORDER_SHARE = 0.3;
/** A step between two neighbours the flood crosses (a table's grain, a shadow's gradient), and how far from the table's colour it may carry. */
const LOCAL_STEP = 10;
const LOCAL_REACH = 2.2;
/** How much more another colour says than more or less light. */
const COLOUR_WEIGHT = 3;
/** Corners of a page are not sharper or blunter than these (degrees): a page in a photo is a squashed rectangle, not a needle. */
const MIN_ANGLE = 40;
const MAX_ANGLE = 140;

interface Small {
  /** Red, green and blue of each pixel, in a row. */
  rgb: Float32Array;
  width: number;
  height: number;
  /** How many pixels of the photo one of these covers across. */
  factor: number;
}

/** The photo as the mean colour of blocks `factor` pixels across. */
function shrink(photo: Pixels): Small {
  const factor = Math.max(1, Math.floor(Math.max(photo.width, photo.height) / WORK_SIDE));
  const width = Math.floor(photo.width / factor);
  const height = Math.floor(photo.height / factor);
  const rgb = new Float32Array(width * height * 3);
  const { data } = photo;
  const area = factor * factor;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let red = 0;
      let green = 0;
      let blue = 0;
      for (let dy = 0; dy < factor; dy++) {
        let at = ((y * factor + dy) * photo.width + x * factor) * 4;
        for (let dx = 0; dx < factor; dx++, at += 4) {
          red += data[at]!;
          green += data[at + 1]!;
          blue += data[at + 2]!;
        }
      }
      const to = (y * width + x) * 3;
      rgb[to] = red / area;
      rgb[to + 1] = green / area;
      rgb[to + 2] = blue / area;
    }
  }
  return { rgb, width, height, factor };
}

type Plane = [number, number, number];

/** The plane c = a + b·u + d·v through the samples (least squares; u and v run from -1 to 1 across the picture). Null when the samples lie on a line. */
function planeThrough(samples: { u: number; v: number; value: number }[]): Plane | null {
  // Normal equations of the three unknowns, solved by Cramer's rule: the picture's border has four sides, so they are never flat.
  let n = 0, su = 0, sv = 0, suu = 0, suv = 0, svv = 0, sc = 0, scu = 0, scv = 0;
  for (const { u, v, value } of samples) {
    n += 1;
    su += u;
    sv += v;
    suu += u * u;
    suv += u * v;
    svv += v * v;
    sc += value;
    scu += value * u;
    scv += value * v;
  }
  const det3 = (a: number[], b: number[], c: number[]) => a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
  const rows = [
    [n, su, sv],
    [su, suu, suv],
    [sv, suv, svv],
  ];
  const det = det3(rows[0]!, rows[1]!, rows[2]!);
  if (Math.abs(det) < 1e-9) return null;
  const rhs = [sc, scu, scv];
  const solved = [0, 1, 2].map((column) => det3(...(rows.map((row, at) => row.map((entry, index) => (index === column ? rhs[at]! : entry))) as [number[], number[], number[]])) / det);
  return solved as Plane;
}

const median = (values: number[]) => values.slice().sort((a, b) => a - b)[values.length >> 1]!;

/**
 * The table's colour at every pixel: a plane per colour through the border's pixels (a table's light is rarely even), fitted again
 * without the border pixels far from the first fit (a page that runs off the picture's edge). Returns how far each pixel is from it,
 * and the same for the border pixels alone; null when too little of the border agrees.
 */
function distancesFromTable(small: Small, border: number[]): { far: Float32Array; reach: number } | null {
  const { rgb, width, height } = small;
  const place = (at: number) => ({ u: (((at % width) + 0.5) / width) * 2 - 1, v: ((Math.floor(at / width) + 0.5) / height) * 2 - 1 });
  const spots = border.map((at) => ({ at, ...place(at) }));
  const fit = (use: typeof spots): Plane[] | null => {
    const planes = [0, 1, 2].map((channel) => planeThrough(use.map((spot) => ({ u: spot.u, v: spot.v, value: rgb[spot.at * 3 + channel]! }))));
    return planes.every((plane) => plane !== null) ? (planes as Plane[]) : null;
  };
  const farFrom = (planes: Plane[], at: number, u: number, v: number) => {
    const table = [0, 1, 2].map((channel) => Math.max(1, planes[channel]![0] + planes[channel]![1] * u + planes[channel]![2] * v));
    const off = [0, 1, 2].map((channel) => rgb[at * 3 + channel]! - table[channel]!);
    // Along the table's own colour is light or shadow; across it is another colour, which tells a card's dark band from a dark table.
    const along = (off[0]! * table[0]! + off[1]! * table[1]! + off[2]! * table[2]!) / Math.hypot(table[0]!, table[1]!, table[2]!);
    const across = Math.sqrt(Math.max(0, off[0]! ** 2 + off[1]! ** 2 + off[2]! ** 2 - along ** 2));
    return Math.hypot(along, across * COLOUR_WEIGHT);
  };

  const first = fit(spots);
  if (!first) return null;
  const firstFar = spots.map((spot) => farFrom(first, spot.at, spot.u, spot.v));
  const keep = 2.5 * median(firstFar) + 8;
  const kept = spots.filter((_, index) => firstFar[index]! <= keep);
  if (kept.length < border.length * MIN_BORDER_SHARE) return null;
  const planes = fit(kept);
  if (!planes) return null;

  const far = new Float32Array(width * height);
  for (let at = 0; at < far.length; at++) {
    const { u, v } = place(at);
    far[at] = farFrom(planes, at, u, v);
  }
  const spread = kept.map((spot) => far[spot.at]!).sort((a, b) => a - b)[Math.floor(kept.length * 0.9)]!;
  return { far, reach: Math.min(56, Math.max(20, spread * 1.6 + 10)) };
}

function borderOf(small: Small): number[] {
  const { width, height } = small;
  const ring = Math.max(2, Math.round(Math.min(width, height) * 0.015));
  const border: number[] = [];
  for (let y = 0; y < height; y++) {
    const inside = y >= ring && y < height - ring;
    for (let x = 0; x < width; x++) if (!inside || x < ring || x >= width - ring) border.push(y * width + x);
  }
  return border;
}

/** The pixels of the picture's border that look like the table, flooded inwards over whatever still looks like it. */
function tableOf(small: Small): Uint8Array | null {
  const { rgb, width, height } = small;
  const border = borderOf(small);
  const distances = distancesFromTable(small, border);
  if (!distances) return null;
  const { far, reach } = distances;

  const table = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  let seeds = 0;
  for (const at of border) {
    if (far[at]! > reach) continue;
    table[at] = 1;
    queue[tail++] = at;
    seeds++;
  }
  if (seeds < border.length * MIN_BORDER_SHARE) return null;

  const join = (from: number, to: number) => {
    if (table[to]) return;
    const close = far[to]! <= reach;
    if (!close) {
      if (far[to]! > reach * LOCAL_REACH) return;
      const step = Math.hypot(rgb[from * 3]! - rgb[to * 3]!, rgb[from * 3 + 1]! - rgb[to * 3 + 1]!, rgb[from * 3 + 2]! - rgb[to * 3 + 2]!);
      if (step > LOCAL_STEP) return;
    }
    table[to] = 1;
    queue[tail++] = to;
  };
  while (head < tail) {
    const at = queue[head++]!;
    const x = at % width;
    if (x > 0) join(at, at - 1);
    if (x < width - 1) join(at, at + 1);
    if (at >= width) join(at, at - width);
    if (at < width * (height - 1)) join(at, at + width);
  }
  return table;
}

/** The biggest connected piece of what is not table: its pixel count and the outline's corner points (pixel corners). */
function biggestPiece(small: Small, table: Uint8Array): { count: number; outline: Point[] } | null {
  const { width, height } = small;
  const label = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let best: { start: number; count: number } | null = null;
  for (let start = 0; start < label.length; start++) {
    if (table[start] || label[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    label[start] = 1;
    while (head < tail) {
      const at = queue[head++]!;
      const x = at % width;
      const visit = (to: number) => {
        if (table[to] || label[to]) return;
        label[to] = 1;
        queue[tail++] = to;
      };
      if (x > 0) visit(at - 1);
      if (x < width - 1) visit(at + 1);
      if (at >= width) visit(at - width);
      if (at < width * (height - 1)) visit(at + width);
    }
    if (!best || tail > best.count) best = { start, count: tail };
  }
  if (!best) return null;

  // Label the winner again (the queue holds only the last piece), then keep its boundary.
  const piece = new Uint8Array(width * height);
  const stack = [best.start];
  piece[best.start] = 1;
  const outline: Point[] = [];
  while (stack.length > 0) {
    const at = stack.pop()!;
    const x = at % width;
    const y = (at - x) / width;
    let edge = false;
    const around = [x > 0 ? at - 1 : -1, x < width - 1 ? at + 1 : -1, y > 0 ? at - width : -1, y < height - 1 ? at + width : -1];
    for (const to of around) {
      if (to < 0 || table[to]) {
        edge = true;
        continue;
      }
      if (!piece[to]) {
        piece[to] = 1;
        stack.push(to);
      }
    }
    if (edge) outline.push({ x, y }, { x: x + 1, y }, { x: x + 1, y: y + 1 }, { x, y: y + 1 });
  }
  return { count: best.count, outline };
}

const turn = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** The convex hull (Andrew's monotone chain), counter-clockwise where y points up. */
function hullOf(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const build = (list: Point[]) => {
    const chain: Point[] = [];
    for (const point of list) {
      while (chain.length >= 2 && turn(chain[chain.length - 2]!, chain[chain.length - 1]!, point) <= 0) chain.pop();
      chain.push(point);
    }
    chain.pop();
    return chain;
  };
  return [...build(sorted), ...build(sorted.reverse())];
}

const areaOf = (polygon: Point[]) => Math.abs(polygon.reduce((sum, point, at) => sum + (point.x * polygon[(at + 1) % polygon.length]!.y - polygon[(at + 1) % polygon.length]!.x * point.y), 0)) / 2;

/** The four hull points that make the quadrilateral of the largest area: for each diagonal, the farthest point on each side of it. */
function widestFour(hull: Point[]): { corners: Point[]; area: number } | null {
  // A pixel outline has a few dozen hull points; a very ragged one is thinned so the search stays a few million steps.
  const step = Math.ceil(hull.length / 160);
  const points = step > 1 ? hull.filter((_, at) => at % step === 0) : hull;
  const n = points.length;
  if (n < 4) return null;
  let best: { corners: Point[]; area: number } | null = null;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      let left = 0;
      let leftAt = -1;
      let right = 0;
      let rightAt = -1;
      for (let k = 0; k < n; k++) {
        if (k === i || k === j) continue;
        const area = Math.abs(turn(points[i]!, points[j]!, points[k]!));
        if (k > i && k < j) {
          if (area > left) {
            left = area;
            leftAt = k;
          }
        } else if (area > right) {
          right = area;
          rightAt = k;
        }
      }
      if (leftAt < 0 || rightAt < 0) continue;
      const area = (left + right) / 2;
      if (!best || area > best.area) best = { corners: [points[i]!, points[leftAt]!, points[j]!, points[rightAt]!], area };
    }
  }
  return best;
}

/** The four corners clockwise on the screen, the one nearest the top left first. */
function inReadingOrder(corners: Point[]): Quad {
  const centreX = corners.reduce((sum, point) => sum + point.x, 0) / 4;
  const centreY = corners.reduce((sum, point) => sum + point.y, 0) / 4;
  const around = [...corners].sort((a, b) => Math.atan2(a.y - centreY, a.x - centreX) - Math.atan2(b.y - centreY, b.x - centreX));
  const first = around.reduce((best, point, at) => (point.x + point.y < around[best]!.x + around[best]!.y ? at : best), 0);
  return [0, 1, 2, 3].map((at) => around[(first + at) % 4]!) as Quad;
}

function cornersAreSane(quad: Quad): boolean {
  return quad.every((corner, at) => {
    const before = quad[(at + 3) % 4]!;
    const after = quad[(at + 1) % 4]!;
    const cosine = ((before.x - corner.x) * (after.x - corner.x) + (before.y - corner.y) * (after.y - corner.y)) / (Math.hypot(before.x - corner.x, before.y - corner.y) * Math.hypot(after.x - corner.x, after.y - corner.y));
    const degrees = (Math.acos(Math.min(1, Math.max(-1, cosine))) * 180) / Math.PI;
    return degrees >= MIN_ANGLE && degrees <= MAX_ANGLE;
  });
}

/** The four corners of the page in the photo, as fractions of it; null when no page can be told from the table with confidence. */
export function findPage(photo: Pixels): Quad | null {
  if (photo.width < 24 || photo.height < 24) return null;
  const small = shrink(photo);
  const table = tableOf(small);
  if (!table) return null;
  const piece = biggestPiece(small, table);
  if (!piece) return null;

  const share = piece.count / (small.width * small.height);
  if (share < MIN_SHARE || share > MAX_SHARE) return null;
  const hull = hullOf(piece.outline);
  if (piece.count / areaOf(hull) < MIN_SOLIDITY) return null;
  const four = widestFour(hull);
  if (!four) return null;
  if (Math.min(piece.count, four.area) / Math.max(piece.count, four.area) < MIN_FIT) return null;

  const quad = inReadingOrder(four.corners);
  if (!isConvexQuad(quad) || !cornersAreSane(quad)) return null;
  const toPhoto = (corner: Point): Point => ({
    x: Math.min(1, Math.max(0, (corner.x * small.factor) / photo.width)),
    y: Math.min(1, Math.max(0, (corner.y * small.factor) / photo.height)),
  });
  return quad.map(toPhoto) as Quad;
}

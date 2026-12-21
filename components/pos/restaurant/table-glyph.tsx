import type { ReactNode } from "react";
import type { StatusFamily } from "@/lib/status-registry";
import { cn } from "@/lib/utils";

/**
 * GU W6: a table drawn as a low-fidelity floor-plan glyph: the table top (round, square or long, by `shape` and its
 * size) with one chair per seat just outside it, the whole turned by `rotation` while the words in the middle stay
 * upright. One part for the back office's floor editor and the board (Restaurant → Tables, the till).
 *
 * - The box is `width` × `height` pixels, the table's footprint on the grid; the chairs are drawn outside it (a few pixels
 *   of room each side), so the part draws past its box and never takes room from the grid.
 * - The top wears `tone` (the status registry's soft fill and line classes on the board, card and hairline in the editor);
 *   the chairs are quiet (`--border-strong`), or tinted by a status family when the table is occupied.
 * - The part draws nothing clickable: it sits inside the tile's own button, link or group (`pointer-events-none`).
 */

/** The most the chairs reach outside the table's top, in pixels (the room a board leaves round its tables). */
export const CHAIR_ROOM = 20;

/**
 * A chair's size for a table of this size (the owner, 24 Nov: chairs that read at a glance, as on a floor-plan sketch):
 * its depth away from the table, its longest length along it, its gap to the top and the room one takes along a side.
 */
export function chairSize(width: number, height: number): { depth: number; length: number; gap: number; pitch: number } {
  const side = Math.min(width, height);
  const depth = Math.min(14, Math.max(6, side * 0.13));
  const length = Math.min(30, Math.max(12, side * 0.3));
  const gap = Math.min(5, Math.max(2, side * 0.04));
  return { depth, length, gap, pitch: length + 6 };
}

export type TableGlyphShape = "square" | "round" | "rectangle";

export interface Chair {
  /** The chair's centre, relative to the table's top-left corner. */
  x: number;
  y: number;
  /** Degrees, the chair's depth axis pointing away from the table. */
  angle: number;
  /** Its length along the table's edge. */
  length: number;
}

/** A rotation kept to 0–359 degrees. */
export function normalizeRotation(rotation: number | null | undefined): number {
  const value = Math.round(rotation ?? 0) % 360;
  return value < 0 ? value + 360 : value;
}

/** Where the chairs of a table stand: exactly `seats` of them, spread evenly round a round table or along the sides of the others. */
export function chairLayout(shape: TableGlyphShape, seats: number, width: number, height: number): Chair[] {
  const count = Math.max(0, Math.trunc(seats));
  if (count === 0) return [];
  const { depth: CHAIR_DEPTH, length: CHAIR_LENGTH, gap: CHAIR_GAP, pitch: CHAIR_PITCH } = chairSize(width, height);
  const out = CHAIR_GAP + CHAIR_DEPTH / 2;

  if (shape === "round") {
    const length = Math.max(3, Math.min(CHAIR_LENGTH, ((Math.PI * (width + height)) / 2 / count) * 0.75));
    const chairs: Chair[] = [];
    for (let i = 0; i < count; i += 1) {
      const turn = -Math.PI / 2 + (2 * Math.PI * i) / count;
      // The chair stands on the ellipse and faces away along its normal.
      const nx = Math.cos(turn) / (width / 2);
      const ny = Math.sin(turn) / (height / 2);
      const norm = Math.hypot(nx, ny) || 1;
      const ux = nx / norm;
      const uy = ny / norm;
      chairs.push({
        x: width / 2 + Math.cos(turn) * (width / 2) + ux * out,
        y: height / 2 + Math.sin(turn) * (height / 2) + uy * out,
        angle: (Math.atan2(uy, ux) * 180) / Math.PI,
        length,
      });
    }
    return chairs;
  }

  // Sides in the order chairs take them: a square's four in turn; a long table's long sides first, then its ends.
  const wide = width >= height;
  const squarish = Math.max(width, height) / Math.max(1, Math.min(width, height)) < 1.25;
  const sides = wide ? (["top", "bottom", "left", "right"] as const) : (["left", "right", "top", "bottom"] as const);
  const lengthOf = (side: (typeof sides)[number]) => (side === "top" || side === "bottom" ? width : height);
  const tally: Record<(typeof sides)[number], number> = { top: 0, bottom: 0, left: 0, right: 0 };

  if (squarish) {
    for (let i = 0; i < count; i += 1) tally[sides[i % 4]!] += 1;
  } else {
    const longs = sides.slice(0, 2);
    const ends = sides.slice(2);
    const room = (side: (typeof sides)[number]) => Math.max(1, Math.floor(lengthOf(side) / CHAIR_PITCH));
    let left = count;
    for (const group of [longs, ends]) {
      let placed = true;
      while (left > 0 && placed) {
        placed = false;
        for (const side of group) {
          if (left > 0 && tally[side] < room(side)) {
            tally[side] += 1;
            left -= 1;
            placed = true;
          }
        }
      }
    }
    // More chairs than the sides hold at a comfortable pitch: they sit closer, all round in turn.
    for (let i = 0; left > 0; i += 1, left -= 1) tally[sides[i % 4]!] += 1;
  }

  const chairs: Chair[] = [];
  for (const side of sides) {
    const k = tally[side];
    const span = lengthOf(side);
    const length = Math.max(3, Math.min(CHAIR_LENGTH, (span / Math.max(1, k)) * 0.75));
    for (let i = 0; i < k; i += 1) {
      const along = ((i + 0.5) / k) * span;
      if (side === "top") chairs.push({ x: along, y: -out, angle: -90, length });
      else if (side === "bottom") chairs.push({ x: along, y: height + out, angle: 90, length });
      else if (side === "left") chairs.push({ x: -out, y: along, angle: 180, length });
      else chairs.push({ x: width + out, y: along, angle: 0, length });
    }
  }
  return chairs;
}

/**
 * The box (in pixels) the table's words may fill, kept inside the top: a round top holds less, and a table turned a
 * quarter turn is as wide as the table is tall (the words stay upright, so they are fitted to what is seen).
 */
export function glyphContent(shape: TableGlyphShape, width: number, height: number, rotation = 0): { width: number; height: number } {
  const turn = normalizeRotation(rotation);
  const quarter = turn % 180 === 90;
  const seenWidth = quarter ? height : width;
  const seenHeight = quarter ? width : height;
  const factor = shape === "round" ? 0.8 : 1;
  const base = { width: Math.max(0, seenWidth * factor - 4), height: Math.max(0, seenHeight * factor - 4) };
  if (turn % 90 === 0) return base;
  const side = Math.min(base.width, base.height);
  return { width: side, height: side };
}

/** A chair's fill: quiet, or the line colour of a status family when the table is occupied (tokens, never a raw colour). */
function chairFill(chairs: "quiet" | StatusFamily): string {
  return chairs === "quiet" ? "var(--border-strong)" : `var(--status-${chairs}-line)`;
}

export function TableGlyph({
  shape,
  seats,
  width,
  height,
  rotation = 0,
  tone,
  chairs = "quiet",
  chairColors,
  occupied,
  topClassName,
  className,
  children,
}: {
  shape: TableGlyphShape;
  seats: number;
  /** The table's footprint in pixels. */
  width: number;
  height: number;
  /** Degrees; the table and its chairs turn, the children do not. */
  rotation?: number;
  /** Classes for the top: its fill and line (the registry's `soft` and `line`, or the card and hairline). */
  tone?: string;
  chairs?: "quiet" | StatusFamily;
  /** TABLES-VIEW-2: the chairs in colours of the caller (token variables): taken ones, free ones. Wins over `chairs` once `occupied` is given. */
  chairColors?: { taken: string; free: string };
  /** FLOOR (owner, 26 Nov): the first `occupied` chairs drawn filled, the rest outlined (a free seat); absent: every chair filled as `chairs` says. */
  occupied?: number;
  /** More classes for the top (a ring, a shadow on hover through the tile's `group`). */
  topClassName?: string;
  className?: string;
  /** The words in the middle of the top, upright, kept inside `glyphContent`. */
  children?: ReactNode;
}) {
  const turn = normalizeRotation(rotation);
  const size = chairSize(width, height);
  const room = Math.ceil(size.gap + size.depth + 2);
  const box = glyphContent(shape, width, height, turn);
  const fill = chairFill(chairs);
  return (
    <span className={cn("pointer-events-none absolute inset-0 block", className)} data-table-glyph={shape} data-rotation={turn || undefined}>
      <span className="absolute inset-0 block" style={turn ? { transform: `rotate(${turn}deg)` } : undefined}>
        <svg aria-hidden className="absolute overflow-visible" style={{ left: -room, top: -room }} width={width + room * 2} height={height + room * 2} viewBox={`${-room} ${-room} ${width + room * 2} ${height + room * 2}`}>
          {chairLayout(shape, seats, width, height).map((chair, index) => (
            <rect
              key={index}
              x={-size.depth / 2}
              y={-chair.length / 2}
              width={size.depth}
              height={chair.length}
              rx={Math.min(size.depth, chair.length) / 2.5}
              transform={`translate(${chair.x} ${chair.y}) rotate(${chair.angle})`}
              // TOUCH (owner, 26 Nov): on a coloured table a taken chair is its family's solid colour, a free one its line colour.
              style={
                occupied === undefined
                  ? { fill }
                  : chairColors
                    ? { fill: index < occupied ? chairColors.taken : chairColors.free }
                    : chairs !== "quiet"
                    ? index < occupied
                      ? { fill: `var(--status-${chairs})`, fillOpacity: 0.6 }
                      : { fill }
                    : index < occupied
                      ? { fill }
                      : { fill: "var(--card)", stroke: "var(--border-strong)", strokeWidth: 1.25 }
              }
              data-chair={occupied === undefined ? "" : index < occupied ? "taken" : "free"}
            />
          ))}
        </svg>
        <span className={cn("absolute inset-0 block border transition-shadow", shape === "round" ? "rounded-full" : "rounded-card", tone, topClassName)} />
      </span>
      <span
        className="absolute flex flex-col items-center justify-center gap-0.5 overflow-hidden text-center"
        style={{ left: (width - box.width) / 2, top: (height - box.height) / 2, width: box.width, height: box.height }}
      >
        {children}
      </span>
    </span>
  );
}

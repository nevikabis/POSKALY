/**
 * K10 signature capture helper (about 2 KB, no runtime package): pointer strokes become a smoothed SVG path and a
 * transparent PNG. The stored picture is always black on transparent so a document prints it the same in light and dark.
 */

export interface SignaturePoint {
  x: number;
  y: number;
}
export type SignatureStroke = SignaturePoint[];

const round = (n: number) => Math.round(n * 10) / 10;

/** One stroke as a smoothed path: quadratic curves through the midpoints of the sampled points. */
export function strokeToPath(stroke: SignatureStroke): string {
  const first = stroke[0];
  if (!first) return "";
  if (stroke.length === 1) return `M${round(first.x)} ${round(first.y)}l0.01 0`; // a dot
  let d = `M${round(first.x)} ${round(first.y)}`;
  for (let i = 1; i < stroke.length - 1; i += 1) {
    const a = stroke[i]!;
    const b = stroke[i + 1]!;
    d += `Q${round(a.x)} ${round(a.y)} ${round((a.x + b.x) / 2)} ${round((a.y + b.y) / 2)}`;
  }
  const last = stroke[stroke.length - 1]!;
  return `${d}L${round(last.x)} ${round(last.y)}`;
}

/** Every stroke as one SVG path string. */
export function strokesToPath(strokes: SignatureStroke[]): string {
  return strokes.map(strokeToPath).join("");
}

/** Under 2 strokes or 20 points is too short to be a signature ("Please sign with your full signature."). */
export function isFullSignature(strokes: SignatureStroke[]): boolean {
  const points = strokes.reduce((sum, stroke) => sum + stroke.length, 0);
  return strokes.length >= 2 && points >= 20;
}

/** A PNG data URL, black on transparent, or "" where no canvas exists (a server, a test). */
export function strokesToPng(strokes: SignatureStroke[], width: number, height: number, scale = 2): string {
  if (typeof document === "undefined") return "";
  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  ctx.scale(scale, scale);
  ctx.strokeStyle = "#000";
  ctx.fillStyle = "#000";
  ctx.lineWidth = 2.5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const stroke of strokes) {
    const first = stroke[0];
    if (!first) continue;
    if (stroke.length === 1) {
      ctx.beginPath();
      ctx.arc(first.x, first.y, 1.25, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(first.x, first.y);
    for (let i = 1; i < stroke.length - 1; i += 1) {
      const a = stroke[i]!;
      const b = stroke[i + 1]!;
      ctx.quadraticCurveTo(a.x, a.y, (a.x + b.x) / 2, (a.y + b.y) / 2);
    }
    const last = stroke[stroke.length - 1]!;
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
  }
  return canvas.toDataURL("image/png");
}

/** A typed name as a PNG (Inter italic 24, black on transparent). */
export function textToPng(name: string, width: number, height: number, scale = 2): string {
  if (typeof document === "undefined") return "";
  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  ctx.scale(scale, scale);
  ctx.fillStyle = "#000";
  ctx.font = "italic 24px Inter, system-ui, sans-serif";
  ctx.textBaseline = "middle";
  ctx.fillText(name, 16, height / 2);
  return canvas.toDataURL("image/png");
}

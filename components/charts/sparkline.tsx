import { chartColor } from "@/components/charts/scale";

/** The sparkline's drawing size (DESIGN section 4.11): 64 by 20. */
const WIDTH = 64;
const HEIGHT = 20;

/**
 * A 64 by 20 line with no axes, for a stat or a table row. It reads from its
 * lowest value to its highest; a flat series draws mid-height. `label`
 * names it for a screen reader (the trend in words, say); without one it is
 * decoration.
 */
export function Sparkline({ values, color = chartColor(0), label, className }: { values: number[]; color?: string; label?: string; className?: string }) {
  if (values.length < 2) return <svg width={WIDTH} height={HEIGHT} className={className} aria-hidden />;
  const low = Math.min(...values);
  const span = Math.max(...values) - low;
  const points = values.map((value, index) => {
    const x = (index / (values.length - 1)) * (WIDTH - 2) + 1;
    const y = span === 0 ? HEIGHT / 2 : HEIGHT - 2 - ((value - low) / span) * (HEIGHT - 4);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return (
    <svg width={WIDTH} height={HEIGHT} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className={className} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <polyline points={points.join(" ")} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

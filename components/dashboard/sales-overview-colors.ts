/**
 * The sales overview's channel colours, shared by its bars
 * (sales-overview-bars.tsx) and its legend and tooltip
 * (sales-overview-card.tsx), so a swatch is always the colour of the bars it
 * names: the till in the accent (chart 1), the back office in the brand's
 * secondary (chart 2); the comparison window in chart-muted (DESIGN section
 * 3.4, 4.11). A module of its own so the legend does not pull the chart's
 * code into the page.
 */

/** SVG fills for the bars. */
export const CHANNEL_FILL = {
  till: "fill-chart-1",
  office: "fill-chart-2",
} as const;

/** The same colours as backgrounds, for the legend's and the tooltip's swatches. */
export const CHANNEL_SWATCH = {
  till: "bg-chart-1",
  office: "bg-chart-2",
} as const;

/** The comparison window's colour, for the grey bars and its swatch. */
export const PREVIOUS_FILL = "var(--chart-muted)";
export const PREVIOUS_SWATCH = "bg-(--chart-muted)";

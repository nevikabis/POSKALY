import { PART_CONDITIONS } from "@/lib/specs/spec-templates";

/**
 * BT Wave 2 Lane HP2 (D-750; 10-auto-parts.md "Specifications ও part condition"): a part's specification (D-774's
 * `auto_parts` template on D-770's `product_specs`) in one short line, pure and client-safe: the till's vehicle search and
 * part-number dialog, the shelf label and the catalogue show the same words.
 *
 *   oil      "10W-40 · API SN · JASO MA2"
 *   tyre     "90/90-17 · 49P"             (size, load index and speed rating together)
 *   battery  "12 Ah · 200 A · Right positive (0)"
 *
 * The condition (Genuine, Aftermarket, Used, Reconditioned) is kept apart: the till shows it as a badge and filters by it.
 */

export type PartCondition = (typeof PART_CONDITIONS)[number];

type Values = Readonly<Record<string, unknown>>;

const text = (value: unknown): string => (value === null || value === undefined ? "" : String(value).trim());

/** The part's condition when its specification names one of the four; null otherwise. */
export function partConditionOf(values: Values | null | undefined): PartCondition | null {
  const said = text(values?.part_condition);
  return (PART_CONDITIONS as readonly string[]).includes(said) ? (said as PartCondition) : null;
}

/** The specification's line (the condition left out); empty when it holds none of the template's values. */
export function partSpecLine(values: Values | null | undefined): string {
  if (!values) return "";
  const parts: string[] = [];
  const viscosity = text(values.viscosity) || text(values.sae);
  if (viscosity) parts.push(viscosity);
  if (text(values.api_class)) parts.push(`API ${text(values.api_class)}`);
  if (text(values.jaso)) parts.push(`JASO ${text(values.jaso)}`);
  const tyre = text(values.tyre_size);
  if (tyre) parts.push(tyre);
  const service = `${text(values.load_index)}${text(values.speed_rating)}`;
  if (service) parts.push(service);
  if (text(values.dot_week_year)) parts.push(`DOT ${text(values.dot_week_year)}`);
  if (text(values.battery_ah)) parts.push(`${text(values.battery_ah)} Ah`);
  if (text(values.cca)) parts.push(`${text(values.cca)} A`);
  if (text(values.terminal_layout)) parts.push(text(values.terminal_layout));
  return parts.join(" · ");
}

/** Whether a part passes the till's condition filter (no filter: every part; a filter: only parts saying it). */
export function conditionPasses(condition: PartCondition | null, wanted: string | null | undefined): boolean {
  if (!wanted) return true;
  return condition === wanted;
}

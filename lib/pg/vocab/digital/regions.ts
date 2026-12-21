/**
 * BT T3 Digital Goods (D-773; docs/business-types/07-digital-goods.md): the words of a digital item's limits, shared by the
 * schema's CHECKs, core's rules, the web's till and set-up screens and (copied, held equal by core's test) the contracts.
 *
 * - A region is where a code or a subscription works. `global` works everywhere (no warning); any other is told at the till
 *   before the item goes into the cart and printed on the receipt.
 * - The daily limit is the most units of one item a customer may buy in a business day.
 */

export const DIGITAL_REGIONS = ["global", "asia", "south_asia", "east_asia", "middle_east", "europe", "uk", "usa", "north_america", "latin_america", "africa", "oceania"] as const;
export type DigitalRegion = (typeof DIGITAL_REGIONS)[number];

/** The region's name as the till, the receipt and the message print it (English; the screens translate by key). */
export const REGION_NAMES: Record<DigitalRegion, string> = {
  global: "Global",
  asia: "Asia",
  south_asia: "South Asia",
  east_asia: "East Asia",
  middle_east: "Middle East",
  europe: "Europe",
  uk: "United Kingdom",
  usa: "USA",
  north_america: "North America",
  latin_america: "Latin America",
  africa: "Africa",
  oceania: "Oceania",
};

export const MAX_DAILY_LIMIT = 1000;
export const REGION_NOTE_MAX = 120;

export const isDigitalRegion = (value: unknown): value is DigitalRegion => typeof value === "string" && (DIGITAL_REGIONS as readonly string[]).includes(value);

/** A region that warns: anything but none or `global`. */
export const regionWarns = (region: DigitalRegion | null | undefined): region is Exclude<DigitalRegion, "global"> => Boolean(region) && region !== "global";

/**
 * What the receipt, the delivery message and the link page say of where it works: "Works only in USA: US Steam accounts",
 * or null when it works everywhere. At most 160 characters (the fulfilment's column).
 */
export function regionLineOf(region: DigitalRegion | null | undefined, note?: string | null): string | null {
  if (!regionWarns(region)) return null;
  const extra = note?.trim();
  return `Works only in ${REGION_NAMES[region]}${extra ? `: ${extra}` : ""}`.slice(0, 160);
}

/**
 * RST9 (RG-02, D-375): where a restaurant's item goes in the kitchen, as one pure rule the server
 * (a tab's send, a counter sale, a tab's `kitchenUnsentCount`) and the till (a counter sale routed
 * offline) both follow, so the two never disagree:
 *
 * - every switched-on station that makes the item's category, in the stations' order;
 * - else the branch's default station (switched on);
 * - else none: the item goes to no station (a branch without a kitchen set up);
 * - a gift card goes to none.
 *
 * RST10 (RG-05, DEC-4) adds the categories that never go to the kitchen: an item of one goes to none,
 * whatever a station makes or the default takes (a bottle of water is not for the cook), and the one
 * switch that sends counter sales to the kitchen at all. RST10 (RG-03, DEC-3) adds the stations that are
 * screen-only and the window in which a replayed offline counter sale still makes a late ticket on them.
 */

/** What the business decided about what goes to the kitchen (Settings → Restaurant, carried in the register's snapshot). */
export interface RoutingRules {
  /** Category ids whose items never go to the kitchen. */
  noKitchenCategories?: readonly string[];
  /** A counter sale sends its items to the kitchen (default: it does); a tab's send is not affected. */
  counterTickets?: boolean;
}

/** A station as the rule reads it. */
export interface RoutingStation {
  id: string;
  /** Where its tickets go: its screen, its printer or both (optional: a rule that only routes does not read it). */
  output?: "screen" | "printer" | "both";
  isActive: boolean;
  isDefault: boolean;
  position: number;
  categoryIds: readonly string[];
}

/** An item as the rule reads it: its product's category and kind. */
export interface RoutingItem {
  categoryId: string | null;
  kind?: string | null;
}

/** The switched-on stations in their order (position, then id for a stable tie). */
export function activeStations<S extends RoutingStation>(stations: readonly S[]): S[] {
  return stations.filter((station) => station.isActive).sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The stations an item goes to, in the stations' order; empty when it goes to none. */
export function stationsForItem<S extends RoutingStation>(item: RoutingItem, stations: readonly S[], rules: RoutingRules = {}): S[] {
  if (item.kind === "gift_card") return [];
  if (item.categoryId && rules.noKitchenCategories?.includes(item.categoryId)) return [];
  const active = activeStations(stations);
  const making = item.categoryId ? active.filter((station) => station.categoryIds.includes(item.categoryId!)) : [];
  if (making.length > 0) return making;
  const fallback = active.find((station) => station.isDefault);
  return fallback ? [fallback] : [];
}

/** The item goes to at least one station. */
export function goesToKitchen(item: RoutingItem, stations: readonly RoutingStation[], rules: RoutingRules = {}): boolean {
  return stationsForItem(item, stations, rules).length > 0;
}

/** Items grouped by the stations they go to, stations in their order; an item to two stations is in both. */
export function routeItems<T extends RoutingItem, S extends RoutingStation>(items: readonly T[], stations: readonly S[], rules: RoutingRules = {}): Array<{ station: S; items: T[] }> {
  const byStation = new Map<string, { station: S; items: T[] }>();
  for (const item of items) {
    for (const station of stationsForItem(item, stations, rules)) {
      const entry = byStation.get(station.id) ?? { station, items: [] };
      entry.items.push(item);
      byStation.set(station.id, entry);
    }
  }
  return activeStations(stations)
    .filter((station) => byStation.has(station.id))
    .map((station) => byStation.get(station.id)!);
}

/**
 * A counter sale's items by the stations they go to: nothing at all when the business switched counter
 * tickets off (RST10, DEC-4), else `routeItems` with the never-to-the-kitchen categories left out. The
 * server's sale hook and the offline till both route a counter sale through this one function.
 */
export function routeCounterSale<T extends RoutingItem, S extends RoutingStation>(items: readonly T[], stations: readonly S[], rules: RoutingRules = {}): Array<{ station: S; items: T[] }> {
  if (rules.counterTickets === false) return [];
  return routeItems(items, stations, rules);
}

/** A station whose tickets only show on its screen: nothing prints, so an offline till cannot reach it (RST10, DEC-3). */
export function isScreenOnly(station: Pick<RoutingStation, "output">): boolean {
  return station.output === "screen";
}

/** How long after the sale an offline counter sale's replay may still make a late ticket on a screen station (RST10, DEC-3). */
export const LATE_TICKET_WINDOW_MS = 30 * 60 * 1000;

/**
 * Whether a replayed offline sale is recent enough for the kitchen to still want its ticket: sold no more than
 * the window ago (a clock a little ahead of the server's still counts). A sale time that is not a number is
 * not recent: the kitchen is not sent something nobody can date.
 */
export function isLateTicketDue(soldAt: Date | number, now: Date | number): boolean {
  const sold = typeof soldAt === "number" ? soldAt : soldAt.getTime();
  const at = typeof now === "number" ? now : now.getTime();
  if (!Number.isFinite(sold) || !Number.isFinite(at)) return false;
  return at - sold <= LATE_TICKET_WINDOW_MS;
}

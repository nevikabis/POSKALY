import "server-only";
import { hasPermission } from "@/lib/access/permissions";
import { scopeOf } from "@/lib/access/scope";
import type { AuthSession } from "@/lib/auth/auth";
import { listCategories } from "@/lib/catalog/categories";
import { REGISTER_READ_PERMISSIONS } from "@/lib/locations/permissions";
import { listRegisters } from "@/lib/locations/registers";
import { getSanitizedSettings } from "@/lib/settings/sanitize-settings";
import { restaurantSettings } from "./restaurant-switch";
import { restaurantVersionOf } from "./restaurant-settings-version";
import { readFloorPlan } from "./floor-plan";
import { listModifierGroupsWithCounts } from "./modifiers";
import { encodeCursor } from "./restaurant-route";
import { readKitchenSetup } from "./stations";
import type { CategoryChoice, FloorPlan, GroupsPage, PrintTillChoice, StationsReads } from "./restaurant-view";
import { listBookingsPage } from "./bookings"; // rst-t5
import { BOOKINGS_PAGE, type Booking } from "./booking-view"; // rst-t5
import type { PosOperator } from "@/lib/pos/operator"; // rst-t5

/**
 * RST5 (D-330): the back office's restaurant pages' loaders. The pages are server components, so they read the
 * services as the person whose page it is (their branch scope decides what a branch read answers) instead of calling
 * the routes the screens use for their later changes (restaurant-client.ts).
 *
 * The set-up screens read switched-off floors, tables and stations too, so a person can switch them back on. Modifier
 * groups are a list; a business has a few dozen at most, so the page reads one page of the most a route gives and
 * offers the rest by a "more" when there are more.
 */

export const GROUPS_PAGE = 200;

// --- rst-t5 ---
/** A page's read: its data, or why it was refused (the page says so instead of failing). */
export type ReservationsRead<T> = { ok: true; data: T } | { ok: false; message: string };

export interface ReservationsReads {
  bookings: ReservationsRead<{ items: Booking[]; nextCursor: string | null }>;
  /** The branch's tables a booking may name. */
  plan: ReservationsRead<FloorPlan>;
}

async function readOf<T>(work: () => Promise<T>): Promise<ReservationsRead<T>> {
  try {
    // Dates as the wire's ISO strings, as the screen's later reloads read them.
    return { ok: true, data: JSON.parse(JSON.stringify(await work())) as T };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not load" };
  }
}

/** RST16 (D-372): Restaurant → Reservations' reads: the range's bookings (every status) and the branch's tables. */
export async function readReservations(locationId: string, range: { from: Date; to: Date }, user: AuthSession["user"]): Promise<ReservationsReads> {
  const u = user as unknown as { isOwner?: boolean; permissions?: string[]; locationIds?: string[]; registerIds?: string[] };
  const operator = { isOwner: Boolean(u.isOwner), permissions: u.permissions ?? [], locationIds: u.locationIds ?? [], registerIds: u.registerIds ?? [] } as unknown as PosOperator;
  const bookings = await readOf(async () => {
    const page = await listBookingsPage({ operator }, { locationId, from: range.from, to: range.to, limit: BOOKINGS_PAGE });
    return { items: page.bookings as unknown as Booking[], nextCursor: page.next ? encodeCursor(page.next) : null };
  });
  const plan = await readOf(() => readFloorPlan(locationId, scopeOf(user)));
  return { bookings, plan };
}
// --- end rst-t5 ---

/** A branch's floors with their tables and sections, switched-off ones too. */
export async function readFloors(locationId: string, user: AuthSession["user"]): Promise<FloorPlan> {
  return readFloorPlan(locationId, scopeOf(user), { includeInactive: true });
}

/** The business's categories, by name (a station's, and the "Add to items" filter). */
async function readCategoryChoices(): Promise<CategoryChoice[]> {
  return (await listCategories()).map((row) => ({ id: row._id, name: row.name, isActive: row.isActive }));
}

/**
 * What the Kitchen stations page shows for a branch. The categories kept from the kitchen and the printing tills are
 * Settings → Restaurant's, and the registers are Settings → Registers': a role that may not read them gets `null`
 * (the cards then say so), never an empty list that a save would write over the real one.
 */
export async function readStations(locationId: string, user: AuthSession["user"]): Promise<StationsReads> {
  const scope = scopeOf(user);
  // One after another: a request's connection runs one statement at a time.
  const setup = await readKitchenSetup(locationId, scope, { includeInactive: true });
  const categories = await readCategoryChoices();
  const mayReadSettings = hasPermission(user.permissions, "settings.restaurant");
  const settings = mayReadSettings ? await restaurantSettings() : null;
  const settingsVersion = mayReadSettings ? restaurantVersionOf(await getSanitizedSettings(user.permissions)) : null;
  const registers = hasPermission(user.permissions, REGISTER_READ_PERMISSIONS)
    ? (await listRegisters(scope, { locationId, includeInactive: false })).map(({ id, name, code }) => ({ id, name, code }))
    : null;
  return { setup, categories, neverToKitchen: settings?.noKitchenCategories ?? null, printTills: settings?.printTills ?? null, registers, settingsVersion };
}

/**
 * Restaurant → Tables, for a manager: the branch's switched-on tills they may work at, which is where the server lets them
 * move another till's order (`takeOverTab`: a register of the tab's branch, in the person's scope).
 */
export async function readOrderTills(locationId: string, user: AuthSession["user"]): Promise<PrintTillChoice[]> {
  return (await listRegisters(scopeOf(user), { locationId, includeInactive: false })).map(({ id, name, code }) => ({ id, name, code }));
}

/** The Modifiers page: the groups with their item counts, and the categories its "Add to items" filters by. */
export async function readModifiersPage(): Promise<{ groups: GroupsPage; categories: CategoryChoice[] }> {
  const page = await listModifierGroupsWithCounts({ limit: GROUPS_PAGE });
  return { groups: { items: page.groups, nextCursor: page.next ? encodeCursor(page.next) : null }, categories: await readCategoryChoices() };
}

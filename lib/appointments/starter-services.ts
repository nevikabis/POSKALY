import { and, eq, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { categories, products } from "@/lib/pg/schema";
import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { slugify } from "@/lib/catalog/slug";
import { createProduct } from "@/lib/products/product-service";
import { assertAppointmentsOnPlan, APPOINTMENT_KEYS, requireAppointmentKey, type AppointmentActor } from "./appointment-actor";
import { saveServiceBooking } from "./service-setup";

/**
 * BT T2 (D-753): a trade's starter services, offered once the business is open and made only when the owner picks them
 * (docs/business-types/05-salon-spa.md: Haircut 30, Facial 60, Manicure 45 minutes). The trade's preset names them (data,
 * nothing written at sign-up); the owner picks some and gives each a price, and each becomes an ordinary service product
 * in the trade's category (made by the product service, so the plan's product limit and the log apply) that can be booked
 * for its minutes (SV1, `saveServiceBooking`). The deposit, the staff who do it and the level prices stay the owner's to
 * set on the service as for any other.
 *
 * Never doubled: a starter is "added" while the business has a service of its name that is not archived (whoever made
 * it), and adding it again skips it. One the owner archived or deleted may be added again.
 */

export interface StarterService {
  /** Stable within the trade (`haircut`). */
  key: string;
  name: string;
  /** The name of one of the trade's categories; the service goes there when the business has it. */
  category: string;
  durationMinutes: number;
}

export interface StarterServiceView extends StarterService {
  /** The business's service of that name, when it has one (not archived): the starter is added. */
  productId: string | null;
}

export interface StarterServicePick {
  key: string;
  /** In the business's currency, 0 or more. */
  price: number;
  /** The owner's own length, in steps of 5 (5 to 480); the starter's when left out. */
  durationMinutes?: number;
}

export interface StarterServicesAdded {
  added: Array<{ key: string; productId: string; name: string }>;
  /** Picks the business had already (a second press, another tab): nothing made. */
  skipped: Array<{ key: string; productId: string; name: string }>;
}

/** What is wrong with a trade's list, for the catalogue's test. */
export function starterServiceProblems(starters: readonly StarterService[], categoryNames: readonly string[]): string[] {
  const problems: string[] = [];
  const keys = new Set<string>();
  const names = new Set<string>();
  for (const starter of starters) {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(starter.key)) problems.push(`starter service "${starter.key}" needs a lower-case key`);
    if (keys.has(starter.key)) problems.push(`starter service "${starter.key}" is named twice`);
    keys.add(starter.key);
    const name = starter.name.trim().toLowerCase();
    if (!name || name.length > 120) problems.push(`starter service "${starter.key}" needs a name`);
    if (names.has(name)) problems.push(`starter service "${starter.name}" repeats a name`);
    names.add(name);
    if (!categoryNames.includes(starter.category)) problems.push(`starter service "${starter.key}" goes in "${starter.category}", which the trade does not open with`);
    if (!validMinutes(starter.durationMinutes)) problems.push(`starter service "${starter.key}" takes ${starter.durationMinutes} minutes: 5 to 480, in steps of 5`);
  }
  return problems;
}

const validMinutes = (minutes: number) => Number.isInteger(minutes) && minutes >= 5 && minutes <= 480 && minutes % 5 === 0;

/** The business's services by lower-cased name (not archived), for the starters' names. */
async function servicesNamed(names: readonly string[]): Promise<Map<string, string>> {
  if (names.length === 0) return new Map();
  const lower = names.map((name) => name.trim().toLowerCase());
  const rows = await getDb()
    .select({ id: products._id, name: products.name })
    .from(products)
    .where(and(eq(products.kind, "service"), ne(products.status, "archived"), sql`lower(${products.name}) in (${sql.join(lower.map((name) => sql`${name}`), sql`, `)})`));
  const found = new Map<string, string>();
  for (const row of rows) if (!found.has(row.name.trim().toLowerCase())) found.set(row.name.trim().toLowerCase(), row.id);
  return found;
}

/** The trade's starters as the owner sees them: each with the business's service of its name, when there is one. */
export async function starterServicesOf(actor: AppointmentActor, starters: readonly StarterService[]): Promise<StarterServiceView[]> {
  await assertAppointmentsOnPlan();
  requireAppointmentKey(actor, APPOINTMENT_KEYS.view, "You cannot see appointments");
  const found = await servicesNamed(starters.map((starter) => starter.name));
  return starters.map((starter) => ({ ...starter, productId: found.get(starter.name.trim().toLowerCase()) ?? null }));
}

/**
 * Makes the starters the owner picked (see the module comment). Needs `appointments.settings` and `products.create`.
 * A pick the trade does not offer, a negative price or a length out of steps is refused before anything is made.
 */
export async function addStarterServices(actor: AppointmentActor, starters: readonly StarterService[], picks: readonly StarterServicePick[]): Promise<StarterServicesAdded> {
  await assertAppointmentsOnPlan();
  requireAppointmentKey(actor, APPOINTMENT_KEYS.settings, "You cannot change how appointments are set up");
  if (!actor.permissions.includes("products.create")) throw new AuthorizationError("You cannot add products");
  const byKey = new Map(starters.map((starter) => [starter.key, starter]));
  if (picks.length === 0) throw new ValidationError({ picks: ["Pick at least one service"] });
  if (new Set(picks.map((pick) => pick.key)).size !== picks.length) throw new ValidationError({ picks: ["A service is picked once"] });
  for (const pick of picks) {
    if (!byKey.has(pick.key)) throw new ValidationError({ picks: [`Not a starter service of this business: ${pick.key}`] });
    if (!(typeof pick.price === "number" && Number.isFinite(pick.price) && pick.price >= 0)) throw new ValidationError({ price: ["A price of 0 or more"] });
    if (pick.durationMinutes !== undefined && !validMinutes(pick.durationMinutes)) throw new ValidationError({ durationMinutes: ["5 to 480 minutes, in steps of 5"] });
  }

  const chosen = picks.map((pick) => ({ pick, starter: byKey.get(pick.key)! }));
  const found = await servicesNamed(chosen.map(({ starter }) => starter.name));
  const slugs = [...new Set(chosen.map(({ starter }) => slugify(starter.category)))];
  const categoryRows = slugs.length > 0 ? await getDb().select({ id: categories._id, slug: categories.slug }).from(categories).where(sql`${categories.slug} in (${sql.join(slugs.map((slug) => sql`${slug}`), sql`, `)})`) : [];
  const categoryOf = new Map(categoryRows.map((row) => [row.slug, row.id]));

  const result: StarterServicesAdded = { added: [], skipped: [] };
  for (const { pick, starter } of chosen) {
    const existing = found.get(starter.name.trim().toLowerCase());
    if (existing) {
      result.skipped.push({ key: starter.key, productId: existing, name: starter.name });
      continue;
    }
    const categoryId = categoryOf.get(slugify(starter.category)) ?? null;
    const product = await createProduct(
      { name: starter.name, kind: "service", price: pick.price, trackStock: false, ...(categoryId ? { categoryId } : {}) },
      { audit: actor.audit, canViewCost: actor.permissions.includes("products.view_cost") },
    );
    await saveServiceBooking(actor, product._id, {
      isBookable: true,
      durationMinutes: pick.durationMinutes ?? starter.durationMinutes,
      bufferBeforeMinutes: 0,
      bufferAfterMinutes: 0,
      capacity: 1,
      skillsNeeded: [],
      levelPricing: false,
      levelPrices: [],
      bookableOnline: true,
      deposit: { kind: "none", value: null },
      resources: [],
    });
    result.added.push({ key: starter.key, productId: product._id, name: starter.name });
  }
  return result;
}

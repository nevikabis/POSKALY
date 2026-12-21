import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import {
  ACTIVATION_SOURCES,
  BODY_CONDITIONS,
  deviceActivations,
  deviceProfiles,
  gradePrices,
  products,
  productVariants,
  SCREEN_CONDITIONS,
  stockSerialEvents,
  stockSerials,
  UNIT_GRADES,
  unitGrades,
  warrantyCards,
  type ActivationSource,
  type BodyCondition,
  type ScreenCondition,
  type UnitGrade,
} from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { isValidId, newId } from "@/lib/ids";
import { normalizeSerial, warrantyUntil } from "@/lib/inventory/serial-rules";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { isCalendarDay } from "@/lib/specifications/spec-rules";

/**
 * BT T3 Electronics (D-771; docs/business-types/03-electronics.md "Device activation", "Used Grade A/B/C"): a device unit's
 * own facts beside its serial row, in an electronics shop (the type-only feature `electronics.devices`, checked by the
 * API's gate).
 *
 * Activation: the day a unit was first switched on and who says so (`store`: set up in the shop; `customer`; `manufacturer`:
 * the maker's portal or registry; `warranty_claim`: found when a claim came in; `other`). One per unit, corrected in place;
 * every save leaves an `edited` serial event, so the trace keeps what was said before. A unit activated while still in stock,
 * or on a day before its sale, is "activated before sale" (an opened box: the till's pick and the trace say so). With its
 * product's warranty basis `activation` (the Device card), the unit's warranty runs from that day: at the sale when it is
 * known then, and again when it is recorded later (the unit's last covered day and its issued card move with it).
 *
 * Grade: a used unit's grade A, B or C with the condition behind it (battery health, screen, body, box and charger, a note);
 * one per unit, regraded in place while the unit is not sold (each save an `edited` event). A product's grade prices (per
 * variant or the product's) price a sale line whose units are all of that grade (`gradeLinePrices`, the sale's step 3): the
 * cashier types nothing, so no override is asked; units of two grades go on two lines.
 */

export const UNIT_LIMITS = { note: 500, activationNote: 300 } as const;
export { ACTIVATION_SOURCES, BODY_CONDITIONS, SCREEN_CONDITIONS, UNIT_GRADES, type ActivationSource, type BodyCondition, type ScreenCondition, type UnitGrade };

export interface UnitActor {
  userId: string | null;
  permissions: readonly string[];
  scope: LocationScope;
}

export interface ActivationView {
  activatedOn: string;
  source: ActivationSource;
  note: string | null;
  /** Activated while in stock, or on a day before the sale's. */
  beforeSale: boolean;
  recordedAt: string;
}

export interface GradeView {
  grade: UnitGrade;
  batteryHealth: number | null;
  screen: ScreenCondition | null;
  body: BodyCondition | null;
  boxIncluded: boolean;
  chargerIncluded: boolean;
  note: string | null;
  gradedAt: string;
}

export interface UnitFacts {
  activation: ActivationView | null;
  grade: GradeView | null;
}

export interface ActivationInput {
  activatedOn: string;
  source: ActivationSource;
  note?: string | null;
}

export interface GradeInput {
  grade: UnitGrade;
  batteryHealth?: number | null;
  screen?: ScreenCondition | null;
  body?: BodyCondition | null;
  boxIncluded?: boolean;
  chargerIncluded?: boolean;
  note?: string | null;
}

const WRITE_ACTIVATION = ["inventory.warranty", "inventory.adjust", "products.edit"] as const;
const WRITE_GRADE = ["inventory.adjust", "products.edit"] as const;

async function shopDay(at: Date = new Date()): Promise<{ day: string; timeZone: string }> {
  const timeZone = resolveTimeZone((await getSettingsLean()).general?.timezone);
  return { day: businessDay(at, timeZone), timeZone };
}

const clean = (value: unknown) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");

/** An activation's problems by field (pure; the screen checks the same before it sends). `today`: the shop's business day. */
export function activationProblems(input: Partial<ActivationInput>, today: string): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const add = (field: string, message: string) => (errors[field] ??= []).push(message);
  if (!isCalendarDay(input.activatedOn)) add("activatedOn", "A day as YYYY-MM-DD");
  else if (input.activatedOn > today) add("activatedOn", "An activation cannot be later than today");
  if (!(ACTIVATION_SOURCES as readonly string[]).includes(String(input.source))) add("source", `One of ${ACTIVATION_SOURCES.join(", ")}`);
  if (clean(input.note).length > UNIT_LIMITS.activationNote) add("note", `At most ${UNIT_LIMITS.activationNote} characters`);
  return errors;
}

/** A grade's problems by field (pure). */
export function gradeProblems(input: Partial<GradeInput>): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const add = (field: string, message: string) => (errors[field] ??= []).push(message);
  if (!(UNIT_GRADES as readonly string[]).includes(String(input.grade))) add("grade", "Grade A, B or C");
  const battery = input.batteryHealth;
  if (battery !== undefined && battery !== null && !(Number.isInteger(battery) && battery >= 0 && battery <= 100)) add("batteryHealth", "Battery health is a whole percent, 0 to 100");
  if (input.screen != null && !(SCREEN_CONDITIONS as readonly string[]).includes(input.screen)) add("screen", `One of ${SCREEN_CONDITIONS.join(", ")}`);
  if (input.body != null && !(BODY_CONDITIONS as readonly string[]).includes(input.body)) add("body", `One of ${BODY_CONDITIONS.join(", ")}`);
  if (clean(input.note).length > UNIT_LIMITS.note) add("note", `At most ${UNIT_LIMITS.note} characters`);
  return errors;
}

/** The grade's words on an event and a label: "Grade B · battery 87% · screen scratched". */
export function gradeSummary(grade: Pick<GradeInput, "grade" | "batteryHealth" | "screen" | "body">): string {
  const parts = [`Grade ${grade.grade}`];
  if (grade.batteryHealth != null) parts.push(`battery ${grade.batteryHealth}%`);
  if (grade.screen) parts.push(`screen ${grade.screen.replace("_", " ")}`);
  if (grade.body) parts.push(`body ${grade.body.replace("_", " ")}`);
  return parts.join(" · ");
}

interface UnitRow {
  id: string;
  productId: string;
  variantId: string | null;
  status: string;
  locationId: string | null;
  soldAt: Date | null;
}

export async function unitFor(serialId: string, actor: UnitActor, executor: Executor = db): Promise<UnitRow> {
  if (!isValidId(serialId)) throw new NotFoundError("Unit not found");
  const [row] = await executor
    .select({ id: stockSerials._id, productId: stockSerials.productId, variantId: stockSerials.variantId, status: stockSerials.status, locationId: stockSerials.locationId, soldAt: stockSerials.soldAt })
    .from(stockSerials)
    .where(eq(stockSerials._id, serialId.toLowerCase()))
    .limit(1);
  // A unit at a branch the person cannot work at is not theirs; a sold one (no branch of its own now) is anyone's here.
  if (!row || (row.status !== "sold" && row.locationId && !canAccessLocation(actor.scope, String(row.locationId)))) throw new NotFoundError("Unit not found");
  return { ...row, id: String(row.id), productId: String(row.productId), variantId: row.variantId ? String(row.variantId) : null, locationId: row.locationId ? String(row.locationId) : null };
}

function beforeSaleOf(activatedOn: string, unit: { status: string; soldAt: Date | null }, timeZone: string): boolean {
  if (unit.status === "sold" && unit.soldAt) return activatedOn < businessDay(unit.soldAt, timeZone);
  return unit.status === "in_stock" || unit.status === "in_transit" || unit.status === "faulty";
}

/** Each unit's activation and grade (one read of each), for the trace, the till's pick and the unit's page. */
export async function unitFactsOf(units: ReadonlyArray<{ id: string; status: string; soldAt: Date | null }>, executor: Executor = db, timeZone?: string): Promise<Map<string, UnitFacts>> {
  const out = new Map<string, UnitFacts>();
  if (units.length === 0) return out;
  const ids = units.map((unit) => unit.id);
  const [activations, grades] = await Promise.all([
    executor.select().from(deviceActivations).where(inArray(deviceActivations.serialId, ids)),
    executor.select().from(unitGrades).where(inArray(unitGrades.serialId, ids)),
  ]);
  if (activations.length === 0 && grades.length === 0) return out;
  const zone = timeZone ?? (await shopDay()).timeZone;
  for (const unit of units) {
    const activation = activations.find((row) => String(row.serialId) === unit.id);
    const grade = grades.find((row) => String(row.serialId) === unit.id);
    if (!activation && !grade) continue;
    out.set(unit.id, {
      activation: activation
        ? { activatedOn: activation.activatedOn, source: activation.source, note: activation.note ?? null, beforeSale: beforeSaleOf(activation.activatedOn, unit, zone), recordedAt: activation.updatedAt.toISOString() }
        : null,
      grade: grade ? gradeViewOf(grade) : null,
    });
  }
  return out;
}

function gradeViewOf(row: typeof unitGrades.$inferSelect): GradeView {
  return {
    grade: row.grade,
    batteryHealth: row.batteryHealth ?? null,
    screen: row.screen ?? null,
    body: row.body ?? null,
    boxIncluded: row.boxIncluded,
    chargerIncluded: row.chargerIncluded,
    note: row.note ?? null,
    gradedAt: row.updatedAt.toISOString(),
  };
}

async function readFacts(unit: UnitRow, executor: Executor = db): Promise<UnitFacts & { serialId: string }> {
  const facts = (await unitFactsOf([unit], executor)).get(unit.id);
  return { serialId: unit.id, activation: facts?.activation ?? null, grade: facts?.grade ?? null };
}

/** A unit's activation and grade. */
export async function readUnitFacts(serialId: string, actor: UnitActor): Promise<UnitFacts & { serialId: string }> {
  return readFacts(await unitFor(serialId, actor));
}

/** The product's warranty months and basis (a unit's profile; no profile: from the sale). */
async function warrantyTermsOf(executor: Executor, productId: string): Promise<{ months: number; basis: "sale" | "activation" }> {
  const [row] = await executor
    .select({ months: products.warrantyMonths, basis: deviceProfiles.warrantyBasis })
    .from(products)
    .leftJoin(deviceProfiles, eq(deviceProfiles.productId, products._id))
    .where(eq(products._id, productId))
    .limit(1);
  return { months: row?.months ?? 0, basis: row?.basis === "activation" ? "activation" : "sale" };
}

/**
 * Record (or correct) a unit's first activation. A sold unit of a product whose warranty runs from activation has its last
 * covered day moved to the activation day plus the months, and its issued cards with it (never before the purchase day).
 */
export async function recordActivation(serialId: string, input: ActivationInput, actor: UnitActor): Promise<UnitFacts & { serialId: string }> {
  if (!WRITE_ACTIVATION.some((key) => hasPermission(actor.permissions, key))) throw new AuthorizationError("You cannot record a unit's activation");
  const { day, timeZone } = await shopDay();
  const problems = activationProblems(input, day);
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  const note = clean(input.note) || null;
  return withTransaction("electronics.units.activation", async (tx: Tx) => {
    const unit = await unitFor(serialId, actor, tx);
    if (input.source === "store") {
      const [received] = await tx.select({ day: stockSerialEvents.receiptDay, at: stockSerialEvents.at })
        .from(stockSerialEvents)
        .where(and(eq(stockSerialEvents.serialId, unit.id), eq(stockSerialEvents.kind, "in_stock"), eq(stockSerialEvents.refType, "receipt")))
        .orderBy(desc(stockSerialEvents._id)).limit(1);
      if (received && input.activatedOn < (received.day ?? businessDay(received.at, timeZone))) {
        throw new ValidationError({ activatedOn: ["In-store activation cannot be before this unit arrived"] });
      }
    }
    const values = { activatedOn: input.activatedOn, source: input.source, note, recordedBy: actor.userId, updatedAt: new Date() };
    await tx
      .insert(deviceActivations)
      .values({ _id: newId(), serialId: unit.id, ...values })
      .onConflictDoUpdate({ target: [deviceActivations.serialId], set: values });
    await tx.insert(stockSerialEvents).values({
      _id: newId(),
      serialId: unit.id,
      kind: "edited",
      refType: "manual",
      byUserId: actor.userId,
      note: `Activated ${input.activatedOn} (${input.source})${note ? `: ${note}` : ""}`.slice(0, 300),
    });
    if (unit.status === "sold") {
      const terms = await warrantyTermsOf(tx, unit.productId);
      if (terms.basis === "activation" && terms.months > 0) {
        const until = warrantyUntil(input.activatedOn, terms.months);
        await tx.update(stockSerials).set({ warrantyUntil: until, updatedAt: new Date() }).where(eq(stockSerials._id, unit.id));
        const cards = await tx.select({ id: warrantyCards._id, purchaseDay: warrantyCards.purchaseDay }).from(warrantyCards).where(and(eq(warrantyCards.serialId, unit.id), eq(warrantyCards.status, "active")));
        for (const card of cards) {
          const expiresOn = until && until > card.purchaseDay ? until : card.purchaseDay;
          await tx.update(warrantyCards).set({ warrantyFrom: input.activatedOn, expiresOn, updatedAt: new Date() }).where(eq(warrantyCards._id, String(card.id)));
        }
      }
    }
    const facts = (await unitFactsOf([unit], tx, timeZone)).get(unit.id);
    return { serialId: unit.id, activation: facts?.activation ?? null, grade: facts?.grade ?? null };
  });
}

/** Save a grade inside the stock transaction that received or regraded the unit. */
export async function writeUnitGrade(tx: Tx, serialId: string, input: GradeInput, userId: string | null): Promise<void> {
  const values = {
    grade: input.grade,
    batteryHealth: input.batteryHealth ?? null,
    screen: input.screen ?? null,
    body: input.body ?? null,
    boxIncluded: input.boxIncluded === true,
    chargerIncluded: input.chargerIncluded === true,
    note: clean(input.note) || null,
    gradedBy: userId,
    updatedAt: new Date(),
  };
  await tx.insert(unitGrades).values({ _id: newId(), serialId: serialId, ...values }).onConflictDoUpdate({ target: unitGrades.serialId, set: values });
  await tx.insert(stockSerialEvents).values({ _id: newId(), serialId: serialId, kind: "edited", refType: "manual", byUserId: userId, note: gradeSummary(input).slice(0, 300) });
}

/** Grade (or regrade) a unit that is not sold. */
export async function gradeUnit(serialId: string, input: GradeInput, actor: UnitActor): Promise<UnitFacts & { serialId: string }> {
  if (!WRITE_GRADE.some((key) => hasPermission(actor.permissions, key))) throw new AuthorizationError("You cannot grade a unit");
  const problems = gradeProblems(input);
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  return withTransaction("electronics.units.grade", async (tx: Tx) => {
    const unit = await unitFor(serialId, actor, tx);
    if (unit.status === "sold") throw new ValidationError("A sold unit keeps the grade it was sold at");
    await writeUnitGrade(tx, unit.id, input, actor.userId);
    return readFacts(unit, tx);
  });
}

/**
 * A sale's units sold just now (`sellSerials`, inside the sale's transaction): those already activated, of a product whose
 * warranty runs from activation, take the activation day plus the months as their last covered day.
 */
export async function applyActivationWarranty(tx: Tx, input: { productId: string; serialIds: readonly string[] }): Promise<void> {
  if (input.serialIds.length === 0) return;
  const activations = await tx.select({ serialId: deviceActivations.serialId, activatedOn: deviceActivations.activatedOn }).from(deviceActivations).where(inArray(deviceActivations.serialId, [...input.serialIds]));
  if (activations.length === 0) return;
  const terms = await warrantyTermsOf(tx, input.productId);
  if (terms.basis !== "activation" || terms.months <= 0) return;
  for (const row of activations) {
    await tx.update(stockSerials).set({ warrantyUntil: warrantyUntil(row.activatedOn, terms.months) }).where(eq(stockSerials._id, String(row.serialId)));
  }
}

/** The activation day each named unit's warranty runs from (its product's basis `activation`), for the warranty card. */
export async function warrantyFromOf(executor: Executor, serialIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (serialIds.length === 0) return out;
  const rows = await executor
    .select({ serialId: deviceActivations.serialId, activatedOn: deviceActivations.activatedOn })
    .from(deviceActivations)
    .innerJoin(stockSerials, eq(stockSerials._id, deviceActivations.serialId))
    .innerJoin(deviceProfiles, eq(deviceProfiles.productId, stockSerials.productId))
    .where(and(inArray(deviceActivations.serialId, [...serialIds]), eq(deviceProfiles.warrantyBasis, "activation")));
  for (const row of rows) out.set(String(row.serialId), row.activatedOn);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Grade prices.

export interface GradePriceRow {
  variantId: string | null;
  grade: UnitGrade;
  price: number;
}

export interface GradePricesView {
  productId: string;
  productName: string;
  price: number;
  variants: Array<{ id: string; name: string }>;
  prices: GradePriceRow[];
}

async function productFor(productId: string, executor: Executor = db) {
  if (!isValidId(productId)) throw new NotFoundError("Product not found");
  const [product] = await executor
    .select({ id: products._id, name: products.name, price: products.price, trackSerials: products.trackSerials })
    .from(products)
    .where(eq(products._id, productId.toLowerCase()))
    .limit(1);
  if (!product) throw new NotFoundError("Product not found");
  return { ...product, id: String(product.id) };
}

export async function readGradePrices(productId: string, executor: Executor = db): Promise<GradePricesView> {
  const product = await productFor(productId, executor);
  const [variants, rows] = await Promise.all([
    executor.select({ id: productVariants._id, name: productVariants.name }).from(productVariants).where(eq(productVariants.productId, product.id)),
    executor.select().from(gradePrices).where(eq(gradePrices.productId, product.id)),
  ]);
  return {
    productId: product.id,
    productName: product.name,
    price: Number(product.price),
    variants: variants.map((row) => ({ id: String(row.id), name: row.name })),
    prices: rows
      .map((row) => ({ variantId: row.variantId ? String(row.variantId) : null, grade: row.grade, price: Number(row.price) }))
      .sort((a, b) => (a.variantId ?? "").localeCompare(b.variantId ?? "") || a.grade.localeCompare(b.grade)),
  };
}

/** Grade prices' problems by row (pure). */
export function gradePriceProblems(rows: ReadonlyArray<Partial<GradePriceRow>>, variantIds: ReadonlySet<string>): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const seen = new Set<string>();
  rows.forEach((row, index) => {
    const add = (message: string) => (errors[`prices.${index}`] ??= []).push(message);
    if (!(UNIT_GRADES as readonly string[]).includes(String(row.grade))) add("Grade A, B or C");
    if (typeof row.price !== "number" || !Number.isFinite(row.price) || row.price < 0) add("A price of 0 or more");
    const variant = row.variantId ? row.variantId.toLowerCase() : null;
    if (variant && !variantIds.has(variant)) add("Not a variant of this product");
    const key = `${variant ?? ""}:${row.grade}`;
    if (seen.has(key)) add("One price per grade (per variant)");
    seen.add(key);
  });
  return errors;
}

/** Save a product's grade prices whole (an empty list clears them). The product must track serial numbers. */
export async function saveGradePrices(productId: string, rows: GradePriceRow[]): Promise<GradePricesView> {
  return withTransaction("electronics.gradePrices.save", async (tx: Tx) => {
    const product = await productFor(productId, tx);
    if (rows.length > 0 && product.trackSerials !== true) throw new ValidationError({ prices: ["Track serial numbers first: a grade belongs to a unit"] });
    const variants = await tx.select({ id: productVariants._id }).from(productVariants).where(eq(productVariants.productId, product.id));
    const problems = gradePriceProblems(rows, new Set(variants.map((row) => String(row.id))));
    if (Object.keys(problems).length > 0) throw new ValidationError(problems);
    await tx.delete(gradePrices).where(eq(gradePrices.productId, product.id));
    if (rows.length > 0) {
      await tx.insert(gradePrices).values(rows.map((row) => ({ _id: newId(), productId: product.id, variantId: row.variantId ? row.variantId.toLowerCase() : null, grade: row.grade, price: row.price })));
    }
    return readGradePrices(product.id, tx);
  });
}

/** The grade price of an item (its variant's, else the product's), or null. */
function gradePriceFor(prices: ReadonlyArray<{ productId: string; variantId: string | null; grade: string; price: number | string }>, productId: string, variantId: string | null, grade: string): number | null {
  const own = variantId ? prices.find((row) => row.productId === productId && row.variantId === variantId && row.grade === grade) : undefined;
  const base = prices.find((row) => row.productId === productId && row.variantId === null && row.grade === grade);
  const hit = own ?? base;
  return hit ? Number(hit.price) : null;
}

/**
 * The sale's step 3 (create-sale's pricing): each line of serial units whose product has grade prices, priced at its units'
 * grade (line index → one unit's price). Units of two grades (or graded and not) on one line of such a product are refused;
 * a grade with no price, or ungraded units, leave the line at its usual price. Lines without serials are not read.
 */
export async function gradeLinePrices(
  lines: ReadonlyArray<{ productId?: string | null; variantId?: string | null; serials?: readonly string[] | null }>,
  executor: Executor = db,
): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  const asked = lines.flatMap((line, index) => (line.productId && line.serials?.length ? [{ index, productId: String(line.productId).toLowerCase(), variantId: line.variantId ? line.variantId.toLowerCase() : null, serials: line.serials.map(normalizeSerial) }] : []));
  if (asked.length === 0) return out;
  const prices = (await executor
    .select({ productId: gradePrices.productId, variantId: gradePrices.variantId, grade: gradePrices.grade, price: gradePrices.price })
    .from(gradePrices)
    .where(inArray(gradePrices.productId, [...new Set(asked.map((line) => line.productId))]))).map((row) => ({ ...row, productId: String(row.productId), variantId: row.variantId ? String(row.variantId) : null }));
  if (prices.length === 0) return out;
  for (const line of asked) {
    if (!prices.some((row) => row.productId === line.productId)) continue;
    const units = await executor
      .select({ serial: stockSerials.serial, serial2: stockSerials.serial2, grade: unitGrades.grade })
      .from(stockSerials)
      .leftJoin(unitGrades, eq(unitGrades.serialId, stockSerials._id))
      .where(
        and(
          eq(stockSerials.productId, line.productId),
          line.variantId ? eq(stockSerials.variantId, line.variantId) : isNull(stockSerials.variantId),
          or(inArray(stockSerials.serial, line.serials), inArray(stockSerials.serial2, line.serials)),
        ),
      );
    const grades = new Set(line.serials.map((serial) => units.find((unit) => unit.serial === serial || unit.serial2 === serial)?.grade ?? null));
    if (grades.size > 1) throw new ValidationError({ [`lines.${line.index}.serials`]: ["Units of different grades go on separate lines: each grade has its own price"] });
    const [grade] = [...grades];
    if (!grade) continue;
    const price = gradePriceFor(prices, line.productId, line.variantId, grade);
    if (price !== null) out.set(line.index, price);
  }
  return out;
}

/** For the till's pick: each grade's price of an item (its variant's over the product's). */
export async function itemGradePrices(productId: string, variantId: string | null, executor: Executor = db): Promise<Partial<Record<UnitGrade, number>>> {
  const rows = (await executor
    .select({ productId: gradePrices.productId, variantId: gradePrices.variantId, grade: gradePrices.grade, price: gradePrices.price })
    .from(gradePrices)
    .where(eq(gradePrices.productId, productId))).map((row) => ({ ...row, productId: String(row.productId), variantId: row.variantId ? String(row.variantId) : null }));
  const out: Partial<Record<UnitGrade, number>> = {};
  for (const grade of UNIT_GRADES) {
    const price = gradePriceFor(rows, productId, variantId, grade);
    if (price !== null) out[grade] = price;
  }
  return out;
}

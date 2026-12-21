import { and, asc, eq, inArray, isNotNull, ne, or } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { categories, products, sizeChartLinks, sizeCharts, SIZE_CHART_STATUSES, SIZE_CHART_UNITS, type SizeChartRowJson, type SizeChartStatus, type SizeChartUnit } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { NotFoundError, ValidationError } from "../api/errors";
import { isValidId, newId } from "../ids";
import { sizeKey } from "./size-scale";

/**
 * BT T2 Fashion (D-766): the customer's size chart. A chart is a table of measurements in cm or inches ("Chest",
 * "Waist", "Length"), a row per size, each value as written ("96" or "96–100", blank when not given). It is for the
 * categories and products it names: a product reads its own chart, else its category's. A category or product named by
 * a chart that another chart had moves to it (one chart each). Archived, never deleted; an archived chart is no one's.
 * `products.view` reads, `products.edit` writes (the contracts say); the till's cashier reads a product's chart.
 */

export const SIZE_CHART_LIMITS = { name: 120, measurements: 12, measurement: 40, rows: 40, size: 20, value: 20, note: 500, categories: 100, products: 200 } as const;

export interface SizeChartView {
  id: string;
  name: string;
  unit: SizeChartUnit;
  measurements: string[];
  rows: SizeChartRowJson[];
  note: string | null;
  status: SizeChartStatus;
  categories: Array<{ id: string; name: string }>;
  products: Array<{ id: string; name: string; sku: string | null }>;
  updatedAt: string;
}

export interface SizeChartInput {
  name: string;
  unit: SizeChartUnit;
  measurements: string[];
  rows: Array<{ size: string; values: Array<string | null> }>;
  note?: string | null;
  status?: SizeChartStatus;
  categoryIds?: string[];
  productIds?: string[];
}

type ChartRow = typeof sizeCharts.$inferSelect;

const clean = (value: unknown) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");

/** The chart as it is kept, or every problem by field. */
export function sizeChartProblems(input: SizeChartInput): { chart: Omit<SizeChartInput, "categoryIds" | "productIds"> & { note: string | null }; errors: Record<string, string[]> } {
  const errors: Record<string, string[]> = {};
  const add = (field: string, message: string) => (errors[field] ??= []).push(message);
  const name = clean(input.name);
  if (!name) add("name", "Give the chart a name");
  else if (name.length > SIZE_CHART_LIMITS.name) add("name", `At most ${SIZE_CHART_LIMITS.name} characters`);
  if (!SIZE_CHART_UNITS.includes(input.unit)) add("unit", "cm or in");
  const status = input.status ?? "active";
  if (!SIZE_CHART_STATUSES.includes(status)) add("status", "active or archived");

  const measurements = (input.measurements ?? []).map(clean);
  if (measurements.length === 0) add("measurements", "Add at least one measurement (Chest, Waist, Length…)");
  if (measurements.length > SIZE_CHART_LIMITS.measurements) add("measurements", `At most ${SIZE_CHART_LIMITS.measurements} measurements`);
  const seenMeasure = new Set<string>();
  measurements.forEach((measure, index) => {
    if (!measure) add(`measurements.${index}`, "Name the measurement");
    else if (measure.length > SIZE_CHART_LIMITS.measurement) add(`measurements.${index}`, `At most ${SIZE_CHART_LIMITS.measurement} characters`);
    else if (seenMeasure.has(measure.toLowerCase())) add(`measurements.${index}`, "This measurement is in the chart already");
    seenMeasure.add(measure.toLowerCase());
  });

  const rows = (input.rows ?? []).map((row) => ({ size: clean(row.size), values: (row.values ?? []).map((value) => clean(value) || null) }));
  if (rows.length === 0) add("rows", "Add at least one size");
  if (rows.length > SIZE_CHART_LIMITS.rows) add("rows", `At most ${SIZE_CHART_LIMITS.rows} sizes`);
  const seenSize = new Set<string>();
  rows.forEach((row, index) => {
    if (!row.size) add(`rows.${index}.size`, "Name the size");
    else if (row.size.length > SIZE_CHART_LIMITS.size) add(`rows.${index}.size`, `At most ${SIZE_CHART_LIMITS.size} characters`);
    else if (seenSize.has(sizeKey(row.size))) add(`rows.${index}.size`, "This size is in the chart already");
    seenSize.add(sizeKey(row.size));
    if (row.values.length !== measurements.length) add(`rows.${index}.values`, "One value per measurement (blank for none)");
    row.values.forEach((value, at) => {
      if (value && value.length > SIZE_CHART_LIMITS.value) add(`rows.${index}.values.${at}`, `At most ${SIZE_CHART_LIMITS.value} characters`);
    });
  });
  const note = clean(input.note ?? "") || null;
  if (note && note.length > SIZE_CHART_LIMITS.note) add("note", `At most ${SIZE_CHART_LIMITS.note} characters`);
  return { chart: { name, unit: input.unit, measurements, rows, note, status }, errors };
}

const idList = (ids: readonly string[] | undefined) => [...new Set((ids ?? []).map((id) => id.toLowerCase()))];

async function viewsOf(rows: readonly ChartRow[], executor: Executor = db): Promise<SizeChartView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row._id);
  const [categoryLinks, productLinks] = await Promise.all([
    executor
      .select({ chartId: sizeChartLinks.chartId, id: categories._id, name: categories.name })
      .from(sizeChartLinks)
      .innerJoin(categories, eq(categories._id, sizeChartLinks.categoryId))
      .where(inArray(sizeChartLinks.chartId, ids))
      .orderBy(asc(categories.name)),
    executor
      .select({ chartId: sizeChartLinks.chartId, id: products._id, name: products.name, sku: products.sku })
      .from(sizeChartLinks)
      .innerJoin(products, eq(products._id, sizeChartLinks.productId))
      .where(inArray(sizeChartLinks.chartId, ids))
      .orderBy(asc(products.name)),
  ]);
  return rows.map((row) => ({
    id: row._id,
    name: row.name,
    unit: row.unit,
    measurements: row.measurements,
    rows: row.rows,
    note: row.note ?? null,
    status: row.status,
    categories: categoryLinks.filter((link) => link.chartId === row._id).map((link) => ({ id: String(link.id), name: link.name })),
    products: productLinks.filter((link) => link.chartId === row._id).map((link) => ({ id: String(link.id), name: link.name, sku: link.sku ?? null })),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

/** Every chart, active first, then by name. */
export async function listSizeCharts(query: { status?: SizeChartStatus | "all" | null } = {}): Promise<{ items: SizeChartView[] }> {
  const status = query.status ?? "active";
  const rows = await db
    .select()
    .from(sizeCharts)
    .where(status === "all" ? undefined : eq(sizeCharts.status, status))
    .orderBy(asc(sizeCharts.status), asc(sizeCharts.name), asc(sizeCharts._id))
    .limit(500);
  return { items: await viewsOf(rows) };
}

export async function readSizeChart(id: string): Promise<SizeChartView> {
  if (!isValidId(id)) throw new NotFoundError("Size chart not found");
  const [row] = await db.select().from(sizeCharts).where(eq(sizeCharts._id, id.toLowerCase())).limit(1);
  if (!row) throw new NotFoundError("Size chart not found");
  return (await viewsOf([row]))[0]!;
}

/** The categories and products a chart is for, checked: known, and a product not archived. */
async function targetsOf(input: SizeChartInput, errors: Record<string, string[]>, executor: Executor) {
  const categoryIds = idList(input.categoryIds);
  const productIds = idList(input.productIds);
  if (categoryIds.length > SIZE_CHART_LIMITS.categories) (errors.categoryIds ??= []).push(`At most ${SIZE_CHART_LIMITS.categories} categories`);
  if (productIds.length > SIZE_CHART_LIMITS.products) (errors.productIds ??= []).push(`At most ${SIZE_CHART_LIMITS.products} products`);
  const validCategories = categoryIds.filter((id) => isValidId(id));
  const validProducts = productIds.filter((id) => isValidId(id));
  const [knownCategories, knownProducts] = await Promise.all([
    validCategories.length ? executor.select({ id: categories._id }).from(categories).where(inArray(categories._id, validCategories)) : [],
    validProducts.length
      ? executor.select({ id: products._id }).from(products).where(and(inArray(products._id, validProducts), ne(products.status, "archived")))
      : [],
  ]);
  const categorySet = new Set(knownCategories.map((row) => String(row.id)));
  const productSet = new Set(knownProducts.map((row) => String(row.id)));
  if (categoryIds.some((id) => !categorySet.has(id))) (errors.categoryIds ??= []).push("Unknown category");
  if (productIds.some((id) => !productSet.has(id))) (errors.productIds ??= []).push("Unknown or archived product");
  return { categoryIds, productIds };
}

async function save(id: string | null, input: SizeChartInput): Promise<SizeChartView> {
  const { chart, errors } = sizeChartProblems(input);
  return withTransaction("fashion.size_chart.save", async (tx) => {
    const targets = await targetsOf(input, errors, tx);
    if (Object.keys(errors).length) throw new ValidationError(errors);
    const now = new Date();
    const values = { name: chart.name, unit: chart.unit, measurements: chart.measurements, rows: chart.rows, note: chart.note, status: chart.status!, updatedAt: now };
    let chartId = id;
    if (chartId) {
      const [updated] = await tx.update(sizeCharts).set(values).where(eq(sizeCharts._id, chartId)).returning({ id: sizeCharts._id });
      if (!updated) throw new NotFoundError("Size chart not found");
    } else {
      chartId = newId();
      await tx.insert(sizeCharts).values({ _id: chartId, ...values, createdAt: now });
    }
    // Its links replaced whole; a category or product another chart had moves here.
    const taken = [
      ...(targets.categoryIds.length ? [inArray(sizeChartLinks.categoryId, targets.categoryIds)] : []),
      ...(targets.productIds.length ? [inArray(sizeChartLinks.productId, targets.productIds)] : []),
    ];
    await tx.delete(sizeChartLinks).where(or(eq(sizeChartLinks.chartId, chartId), ...taken));
    const links = [
      ...targets.categoryIds.map((categoryId) => ({ _id: newId(), chartId: chartId!, categoryId, productId: null })),
      ...targets.productIds.map((productId) => ({ _id: newId(), chartId: chartId!, productId, categoryId: null })),
    ];
    if (links.length) await tx.insert(sizeChartLinks).values(links);
    const [row] = await tx.select().from(sizeCharts).where(eq(sizeCharts._id, chartId)).limit(1);
    return (await viewsOf([row!], tx))[0]!;
  });
}

export const createSizeChart = (input: SizeChartInput) => save(null, input);

export function updateSizeChart(id: string, input: SizeChartInput): Promise<SizeChartView> {
  if (!isValidId(id)) throw new NotFoundError("Size chart not found");
  return save(id.toLowerCase(), input);
}

/** A product's chart: its own, else its category's; an archived chart is no one's. Null when it has none. */
export async function sizeChartForProduct(productId: string): Promise<{ productId: string; productName: string; chart: SizeChartView | null; from: "product" | "category" | null }> {
  if (!isValidId(productId)) throw new NotFoundError("Product not found");
  const id = productId.toLowerCase();
  const [product] = await db.select({ id: products._id, name: products.name, categoryId: products.categoryId }).from(products).where(eq(products._id, id)).limit(1);
  if (!product) throw new NotFoundError("Product not found");
  const links = await db
    .select({ chartId: sizeChartLinks.chartId, productId: sizeChartLinks.productId, categoryId: sizeChartLinks.categoryId })
    .from(sizeChartLinks)
    .innerJoin(sizeCharts, eq(sizeCharts._id, sizeChartLinks.chartId))
    .where(
      and(
        eq(sizeCharts.status, "active"),
        or(eq(sizeChartLinks.productId, id), product.categoryId ? and(isNotNull(sizeChartLinks.categoryId), eq(sizeChartLinks.categoryId, product.categoryId)) : undefined),
      ),
    );
  const own = links.find((link) => link.productId === id);
  const link = own ?? links.find((entry) => entry.categoryId);
  const chart = link ? await readSizeChart(link.chartId) : null;
  return { productId: id, productName: product.name, chart, from: own ? "product" : link ? "category" : null };
}

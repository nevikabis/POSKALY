import { and, asc, eq, inArray, notInArray, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { categories, partFitments, products, stockLevels, vehicleModels } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { NotFoundError } from "@/lib/api/errors";
import { newId } from "@/lib/ids";
import { clean, failIf, idOrNotFound, problemsBag, requireAny, requireBranch, shopToday, textOrNull, type AutoPartsViewer } from "@/lib/auto-parts/auto-parts-access";
import { FITMENT_SOURCES, madeIn, vehicleModelLabel, yearsOf, type FitmentSnapshot, type FitmentSource } from "./fitment-rules";
import { READ_CATALOGUE, vehicleModelView, WRITE_CATALOGUE, type VehicleModelView } from "./vehicle-models";
import { conditionPasses, type PartCondition } from "@/lib/auto-parts/specs/part-spec-rules";
import { partSpecSummaries } from "@/lib/auto-parts/specs/part-specs";

/**
 * BT P Auto Parts (D-777): which part fits which vehicle (`part_fitments`), verified or not, and the till's cascade
 * make → model → year → category → part with a verified badge and the branch's stock.
 *
 * A product's fitments are saved whole from its page (configuration, not a ledger): a pair left out is `void`, a pair sent
 * again is active again (one row per pair). Verifying stamps who and when; unverifying clears it. The till's snapshot
 * (`fitmentSnapshot`) is every active model and every active fitment of an active product, so the cascade runs offline
 * (fitment-rules.ts `cascadeStep`, `partsFitting`) exactly as the server's `fitmentCascade` answers online.
 */

export interface FitmentRowInput {
  vehicleModelId: string;
  source?: FitmentSource;
  verified?: boolean;
  position?: string | null;
  note?: string | null;
}

export interface FitmentView {
  id: string;
  productId: string;
  vehicleModel: VehicleModelView;
  source: FitmentSource;
  verified: boolean;
  verifiedAt: string | null;
  position: string | null;
  note: string | null;
}

async function productOf(productId: string, executor: Tx | typeof db = db) {
  const [row] = await executor
    .select({ id: products._id, name: products.name, kind: products.kind })
    .from(products)
    .where(eq(products._id, idOrNotFound(productId, "Product not found")))
    .limit(1);
  if (!row) throw new NotFoundError("Product not found");
  return row;
}

export async function productFitments(productId: string, viewer: AutoPartsViewer): Promise<{ productId: string; productName: string; fitments: FitmentView[] }> {
  requireAny(viewer, READ_CATALOGUE);
  const product = await productOf(productId);
  const rows = await db
    .select({ fit: partFitments, model: vehicleModels })
    .from(partFitments)
    .innerJoin(vehicleModels, eq(vehicleModels._id, partFitments.vehicleModelId))
    .where(and(eq(partFitments.productId, product.id), eq(partFitments.status, "active")))
    .orderBy(asc(sql`lower(${vehicleModels.make})`), asc(sql`lower(${vehicleModels.model})`), asc(vehicleModels.yearFrom));
  return {
    productId: product.id,
    productName: product.name,
    fitments: rows.map(({ fit, model }) => ({
      id: fit._id,
      productId: fit.productId,
      vehicleModel: vehicleModelView(model),
      source: fit.source,
      verified: fit.verification === "verified",
      verifiedAt: fit.verifiedAt?.toISOString() ?? null,
      position: fit.position ?? null,
      note: fit.note ?? null,
    })),
  };
}

export function fitmentRowsProblems(rows: readonly FitmentRowInput[]): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (rows.length > 500) add("fitments", "At most 500 vehicles per part");
  const seen = new Set<string>();
  rows.forEach((row, index) => {
    const id = String(row.vehicleModelId ?? "").toLowerCase();
    if (!/^[0-9a-f]{24}$/.test(id)) add(`fitments.${index}.vehicleModelId`, "Pick a vehicle model");
    else if (seen.has(id)) add(`fitments.${index}.vehicleModelId`, "This vehicle is listed twice");
    seen.add(id);
    if (row.source !== undefined && !(FITMENT_SOURCES as readonly string[]).includes(row.source)) add(`fitments.${index}.source`, `One of ${FITMENT_SOURCES.join(", ")}`);
    if (clean(row.position).length > 60) add(`fitments.${index}.position`, "At most 60 characters");
    if (clean(row.note).length > 300) add(`fitments.${index}.note`, "At most 300 characters");
  });
  return problems;
}

/** Save a product's fitments whole. */
export async function saveProductFitments(productId: string, rows: readonly FitmentRowInput[], viewer: AutoPartsViewer) {
  requireAny(viewer, WRITE_CATALOGUE);
  failIf(fitmentRowsProblems(rows));
  const ids = rows.map((row) => row.vehicleModelId.toLowerCase());
  await withTransaction("autoParts.fitments.save", async (tx) => {
    const product = await productOf(productId, tx);
    if (ids.length) {
      const known = await tx.select({ id: vehicleModels._id }).from(vehicleModels).where(inArray(vehicleModels._id, ids));
      const knownIds = new Set(known.map((row) => row.id));
      const { problems, add } = problemsBag();
      ids.forEach((id, index) => {
        if (!knownIds.has(id)) add(`fitments.${index}.vehicleModelId`, "Vehicle model not found");
      });
      failIf(problems);
    }
    // Pairs left out are void (kept: a sale or a report may have read them).
    await tx
      .update(partFitments)
      .set({ status: "void", updatedAt: new Date() })
      .where(and(eq(partFitments.productId, product.id), eq(partFitments.status, "active"), ids.length ? notInArray(partFitments.vehicleModelId, ids) : undefined));
    const existing = ids.length
      ? await tx.select().from(partFitments).where(and(eq(partFitments.productId, product.id), inArray(partFitments.vehicleModelId, ids)))
      : [];
    const byModel = new Map(existing.map((row) => [row.vehicleModelId, row]));
    const now = new Date();
    for (const row of rows) {
      const modelId = row.vehicleModelId.toLowerCase();
      const before = byModel.get(modelId);
      const verified = row.verified === true;
      const keepStamp = verified && before?.verification === "verified" && before.status === "active";
      const values = {
        source: row.source ?? before?.source ?? "manual",
        verification: verified ? ("verified" as const) : ("unverified" as const),
        verifiedBy: verified ? (keepStamp ? before!.verifiedBy : viewer.userId) : null,
        verifiedAt: verified ? (keepStamp ? before!.verifiedAt : now) : null,
        position: textOrNull(row.position),
        note: textOrNull(row.note),
        status: "active" as const,
        updatedAt: now,
      };
      await tx
        .insert(partFitments)
        .values({ _id: newId(), productId: product.id, vehicleModelId: modelId, ...values })
        .onConflictDoUpdate({ target: [partFitments.productId, partFitments.vehicleModelId], set: values });
    }
  });
  return productFitments(productId, viewer);
}

export interface CascadeQuery {
  make?: string;
  model?: string;
  year?: number;
  categoryId?: string;
  locationId?: string;
  /** BT HP2 (D-750): only the parts whose specification says this condition (Genuine, Aftermarket, Used, Reconditioned). */
  condition?: string;
}

export interface CascadePart {
  productId: string;
  name: string;
  sku: string | null;
  categoryId: string | null;
  price: number;
  verified: boolean;
  /** The branch's on hand less reserved; null when no branch was asked. */
  available: number | null;
  bin: string | null;
  fits: string[];
  /** BT HP2 (D-750): the part's condition and its spec line (oil, tyre, battery), from its specification. */
  condition: PartCondition | null;
  spec: string;
}

export interface CascadeAnswer {
  makes: string[];
  models: string[];
  years: number[];
  categories: Array<{ id: string | null; name: string; count: number }>;
  parts: CascadePart[];
}

/** The till's cascade online: each step's choices and, once the model is chosen, the parts that fit. */
export async function fitmentCascade(query: CascadeQuery, viewer: AutoPartsViewer): Promise<CascadeAnswer> {
  requireAny(viewer, READ_CATALOGUE);
  if (query.locationId) requireBranch(viewer, query.locationId);
  const thisYear = Number((await shopToday()).slice(0, 4));
  const active = eq(vehicleModels.status, "active");
  const makeRows = await db.selectDistinct({ make: vehicleModels.make }).from(vehicleModels).where(active);
  const makes = [...new Map(makeRows.map((row) => [row.make.toLowerCase(), row.make])).values()].sort((a, b) => a.localeCompare(b));
  const answer: CascadeAnswer = { makes, models: [], years: [], categories: [], parts: [] };
  const make = clean(query.make).toLowerCase();
  if (!make) return answer;
  const ofMake = await db.select().from(vehicleModels).where(and(active, sql`lower(${vehicleModels.make}) = ${make}`));
  answer.models = [...new Map(ofMake.map((row) => [row.model.toLowerCase(), row.model])).values()].sort((a, b) => a.localeCompare(b));
  const model = clean(query.model).toLowerCase();
  if (!model) return answer;
  const ofModel = ofMake.filter((row) => row.model.toLowerCase() === model);
  answer.years = yearsOf(ofModel, thisYear);
  const chosen = typeof query.year === "number" ? ofModel.filter((row) => madeIn(row, query.year!, thisYear)) : ofModel;
  if (chosen.length === 0) return answer;
  const labels = new Map(chosen.map((row) => [row._id, vehicleModelLabel(row, { years: true })]));
  const where: SQL[] = [inArray(partFitments.vehicleModelId, [...labels.keys()]), eq(partFitments.status, "active"), eq(products.status, "active")];
  const rows = await db
    .select({
      productId: products._id,
      name: products.name,
      sku: products.sku,
      categoryId: products.categoryId,
      categoryName: categories.name,
      price: products.price,
      verification: partFitments.verification,
      vehicleModelId: partFitments.vehicleModelId,
    })
    .from(partFitments)
    .innerJoin(products, eq(products._id, partFitments.productId))
    .leftJoin(categories, eq(categories._id, products.categoryId))
    .where(and(...where));
  const byProduct = new Map<string, CascadePart & { categoryName: string | null }>();
  for (const row of rows) {
    const part = byProduct.get(row.productId) ?? {
      productId: row.productId,
      name: row.name,
      sku: row.sku ?? null,
      categoryId: row.categoryId ?? null,
      categoryName: row.categoryName ?? null,
      price: Number(row.price),
      verified: false,
      available: null,
      bin: null,
      fits: [],
      condition: null,
      spec: "",
    };
    part.verified ||= row.verification === "verified";
    const label = labels.get(row.vehicleModelId);
    if (label && !part.fits.includes(label)) part.fits.push(label);
    byProduct.set(row.productId, part);
  }
  const counts = new Map<string, { id: string | null; name: string; count: number }>();
  for (const part of byProduct.values()) {
    const keyOf = part.categoryId ?? "";
    const entry = counts.get(keyOf) ?? { id: part.categoryId, name: part.categoryName ?? "", count: 0 };
    entry.count += 1;
    counts.set(keyOf, entry);
  }
  answer.categories = [...counts.values()].sort((a, b) => a.name.localeCompare(b.name));
  let parts = [...byProduct.values()];
  if (query.categoryId !== undefined) parts = parts.filter((part) => (part.categoryId ?? "") === (query.categoryId ?? ""));
  // BT HP2 (D-750): each part's condition and spec line, and the condition filter.
  if (parts.length) {
    const specs = await partSpecSummaries(parts.map((part) => part.productId));
    for (const part of parts) {
      const found = specs.get(part.productId);
      part.condition = found?.condition ?? null;
      part.spec = found?.spec ?? "";
    }
    parts = parts.filter((part) => conditionPasses(part.condition as never, query.condition));
  }
  if (query.locationId && parts.length) {
    const levels = await db
      .select({ productId: stockLevels.productId, onHand: stockLevels.onHand, reserved: stockLevels.reserved, bin: stockLevels.bin })
      .from(stockLevels)
      .where(and(eq(stockLevels.locationId, query.locationId.toLowerCase()), inArray(stockLevels.productId, parts.map((part) => part.productId))));
    const stock = new Map<string, { available: number; bin: string | null }>();
    for (const level of levels) {
      const entry = stock.get(level.productId) ?? { available: 0, bin: null };
      entry.available += Number(level.onHand) - Number(level.reserved);
      entry.bin ??= level.bin ?? null;
      stock.set(level.productId, entry);
    }
    for (const part of parts) {
      part.available = stock.get(part.productId)?.available ?? 0;
      part.bin = stock.get(part.productId)?.bin ?? null;
    }
  }
  answer.parts = parts
    .map(({ categoryName: _categoryName, ...part }) => part)
    .sort((a, b) => Number(b.verified) - Number(a.verified) || Number((b.available ?? 0) > 0) - Number((a.available ?? 0) > 0) || a.name.localeCompare(b.name));
  return answer;
}

/** The till's offline snapshot: every active model and every active fitment of an active product, with a version to refresh by. */
export async function fitmentSnapshot(viewer: AutoPartsViewer): Promise<FitmentSnapshot & { version: string }> {
  requireAny(viewer, READ_CATALOGUE);
  const models = await db.select().from(vehicleModels).where(eq(vehicleModels.status, "active"));
  const fits = await db
    .select({ productId: partFitments.productId, vehicleModelId: partFitments.vehicleModelId, verification: partFitments.verification })
    .from(partFitments)
    .innerJoin(products, eq(products._id, partFitments.productId))
    .where(and(eq(partFitments.status, "active"), eq(products.status, "active")));
  // The version moves with any change: a model edited or archived, a fitment added, verified or voided.
  const [modelClock] = await db.select({ at: sql<string | null>`max(${vehicleModels.updatedAt})` }).from(vehicleModels);
  const [fitClock] = await db.select({ at: sql<string | null>`max(${partFitments.updatedAt})`, count: sql<number>`count(*)::int` }).from(partFitments);
  const times = [modelClock?.at, fitClock?.at].filter((value): value is string => Boolean(value)).map((value) => new Date(value).getTime());
  const fitments: FitmentSnapshot["fitments"] = {};
  for (const row of fits) (fitments[row.productId] ??= []).push([row.vehicleModelId, row.verification === "verified"]);
  return {
    version: times.length ? `${new Date(Math.max(...times)).toISOString()}#${models.length}.${fitClock?.count ?? 0}` : "0",
    models: models.map((row) => ({
      id: row._id,
      vehicleType: row.vehicleType,
      make: row.make,
      model: row.model,
      yearFrom: row.yearFrom,
      yearTo: row.yearTo ?? null,
      engine: row.engine ?? null,
      engineCc: row.engineCc ?? null,
      fuel: row.fuel ?? null,
    })),
    fitments,
  };
}

/** A part's fitment in one line for a label or a receipt: "Yamaha FZ 2019–2023, Honda CB Hornet 160R 2018–" (at most `max`). */
export async function fitmentSummaryOf(productIds: readonly string[], max = 3): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (productIds.length === 0) return out;
  const rows = await db
    .select({ productId: partFitments.productId, model: vehicleModels })
    .from(partFitments)
    .innerJoin(vehicleModels, eq(vehicleModels._id, partFitments.vehicleModelId))
    .where(and(inArray(partFitments.productId, [...new Set(productIds)]), eq(partFitments.status, "active")))
    .orderBy(asc(sql`lower(${vehicleModels.make})`), asc(vehicleModels.yearFrom));
  const lists = new Map<string, string[]>();
  for (const row of rows) (lists.get(row.productId) ?? lists.set(row.productId, []).get(row.productId)!).push(vehicleModelLabel(row.model, { engine: false }));
  for (const [productId, labels] of lists) out.set(productId, labels.length > max ? `${labels.slice(0, max).join(", ")} +${labels.length - max}` : labels.join(", "));
  return out;
}

import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { partDiagramHotspots, partDiagrams, products, stockLevels, vehicleModels } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { newId } from "@/lib/ids";
import { clean, failIf, idOrNotFound, problemsBag, requireAny, requireBranch, textOrNull, type AutoPartsViewer } from "@/lib/auto-parts/auto-parts-access";
import { vehicleModelLabel } from "@/lib/auto-parts/fitment/fitment-rules";
import { fitmentSummaryOf } from "@/lib/auto-parts/fitment/part-fitments";
import type { PartCondition } from "@/lib/auto-parts/specs/part-spec-rules";
import { partSpecSummaries } from "@/lib/auto-parts/specs/part-specs";
import { READ_CATALOGUE, WRITE_CATALOGUE } from "@/lib/auto-parts/fitment/vehicle-models";

/**
 * BT P Auto Parts (D-777): exploded diagrams (`part_diagrams`: an uploaded drawing, optionally for one vehicle model) with
 * numbered hotspots (`part_diagram_hotspots`: x and y in percent of the image, so they stay put at any size) that point at
 * parts. The counter taps a number to see the part, its price and stock, and adds it to the sale. A diagram's hotspots are
 * saved whole (the ones left out are `void`, never deleted). The image is a URL of the shop's uploaded files (the
 * product photo upload's), http(s) or a site path only.
 *
 * Shelf labels (`shelfLabelItems`): for the parts asked, the name, SKU, barcode, price, the bin where the branch keeps it
 * (the stock level's `bin`) and the fitment in a line, for a shelf or bin label the back office prints.
 */

export interface HotspotInput {
  callout: string;
  x: number;
  y: number;
  productId: string;
  note?: string | null;
}

export interface DiagramInput {
  title: string;
  vehicleModelId?: string | null;
  imageUrl: string;
  note?: string | null;
}

export interface DiagramView {
  id: string;
  title: string;
  vehicleModel: { id: string; label: string } | null;
  imageUrl: string;
  note: string | null;
  status: "active" | "archived";
  hotspots: Array<{ id: string; callout: string; x: number; y: number; productId: string; productName: string; sku: string | null; price: number; available: number | null; note: string | null }>;
  updatedAt: string;
}

const isImageUrl = (value: string) => /^https?:\/\/\S+$/i.test(value) || /^\/[^\s/][^\s]*$/.test(value);

export async function findDiagrams(query: { vehicleModelId?: string; productId?: string; status?: "active" | "archived" }, viewer: AutoPartsViewer) {
  requireAny(viewer, READ_CATALOGUE);
  const where = [eq(partDiagrams.status, query.status ?? "active")];
  if (query.vehicleModelId) where.push(eq(partDiagrams.vehicleModelId, idOrNotFound(query.vehicleModelId, "Vehicle model not found")));
  if (query.productId) {
    const withPart = await db
      .selectDistinct({ diagramId: partDiagramHotspots.diagramId })
      .from(partDiagramHotspots)
      .where(and(eq(partDiagramHotspots.productId, idOrNotFound(query.productId, "Product not found")), eq(partDiagramHotspots.status, "active")));
    if (withPart.length === 0) return [];
    where.push(inArray(partDiagrams._id, withPart.map((row) => row.diagramId)));
  }
  const rows = await db.select({ diagram: partDiagrams, model: vehicleModels }).from(partDiagrams).leftJoin(vehicleModels, eq(vehicleModels._id, partDiagrams.vehicleModelId)).where(and(...where)).orderBy(asc(partDiagrams.title));
  return rows.map((row) => ({ id: row.diagram._id, title: row.diagram.title, imageUrl: row.diagram.imageUrl, vehicleModel: row.model ? { id: row.model._id, label: vehicleModelLabel(row.model, { engine: false }) } : null, status: row.diagram.status }));
}

export async function readDiagram(id: string, viewer: AutoPartsViewer, locationId?: string): Promise<DiagramView> {
  requireAny(viewer, READ_CATALOGUE);
  if (locationId) requireBranch(viewer, locationId);
  const diagramId = idOrNotFound(id, "Diagram not found");
  const [row] = await db.select({ diagram: partDiagrams, model: vehicleModels }).from(partDiagrams).leftJoin(vehicleModels, eq(vehicleModels._id, partDiagrams.vehicleModelId)).where(eq(partDiagrams._id, diagramId)).limit(1);
  if (!row) throw new NotFoundError("Diagram not found");
  const spots = await db
    .select({ spot: partDiagramHotspots, name: products.name, sku: products.sku, price: products.price })
    .from(partDiagramHotspots)
    .innerJoin(products, eq(products._id, partDiagramHotspots.productId))
    .where(and(eq(partDiagramHotspots.diagramId, diagramId), eq(partDiagramHotspots.status, "active")))
    .orderBy(asc(partDiagramHotspots.position));
  const stock = new Map<string, number>();
  if (locationId && spots.length) {
    const levels = await db
      .select({ productId: stockLevels.productId, onHand: stockLevels.onHand, reserved: stockLevels.reserved })
      .from(stockLevels)
      .where(and(eq(stockLevels.locationId, locationId.toLowerCase()), inArray(stockLevels.productId, spots.map((spot) => spot.spot.productId))));
    for (const level of levels) stock.set(level.productId, (stock.get(level.productId) ?? 0) + Number(level.onHand) - Number(level.reserved));
  }
  return {
    id: row.diagram._id,
    title: row.diagram.title,
    vehicleModel: row.model ? { id: row.model._id, label: vehicleModelLabel(row.model, { engine: false }) } : null,
    imageUrl: row.diagram.imageUrl,
    note: row.diagram.note ?? null,
    status: row.diagram.status,
    hotspots: spots.map(({ spot, name, sku, price }) => ({
      id: spot._id,
      callout: spot.callout,
      x: Number(spot.x),
      y: Number(spot.y),
      productId: spot.productId,
      productName: name,
      sku: sku ?? null,
      price: Number(price),
      available: locationId ? (stock.get(spot.productId) ?? 0) : null,
      note: spot.note ?? null,
    })),
    updatedAt: row.diagram.updatedAt.toISOString(),
  };
}

export function diagramProblems(input: Partial<DiagramInput>, hotspots: readonly HotspotInput[]): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (!clean(input.title)) add("title", "Name the diagram (Front brake assembly, …)");
  else if (clean(input.title).length > 200) add("title", "At most 200 characters");
  const url = clean(input.imageUrl);
  if (!url) add("imageUrl", "Upload the drawing");
  else if (url.length > 2048 || !isImageUrl(url)) add("imageUrl", "An uploaded image's address");
  if (clean(input.note).length > 500) add("note", "At most 500 characters");
  if (hotspots.length > 300) add("hotspots", "At most 300 hotspots");
  hotspots.forEach((spot, index) => {
    if (!clean(spot.callout) || clean(spot.callout).length > 20) add(`hotspots.${index}.callout`, "The number on the drawing (at most 20 characters)");
    if (typeof spot.x !== "number" || !(spot.x >= 0 && spot.x <= 100)) add(`hotspots.${index}.x`, "0 to 100 (% of the width)");
    if (typeof spot.y !== "number" || !(spot.y >= 0 && spot.y <= 100)) add(`hotspots.${index}.y`, "0 to 100 (% of the height)");
    if (typeof spot.productId !== "string" || !/^[0-9a-fA-F]{24}$/.test(spot.productId)) add(`hotspots.${index}.productId`, "Pick the part");
    if (clean(spot.note).length > 200) add(`hotspots.${index}.note`, "At most 200 characters");
  });
  return problems;
}

/** Add a diagram (`id` null) or change one, its hotspots saved whole. */
export async function saveDiagram(id: string | null, input: DiagramInput, hotspots: readonly HotspotInput[], viewer: AutoPartsViewer): Promise<DiagramView> {
  requireAny(viewer, WRITE_CATALOGUE);
  failIf(diagramProblems(input, hotspots));
  const diagramId = await withTransaction("autoParts.diagrams.save", async (tx) => {
    if (input.vehicleModelId) {
      const [model] = await tx.select({ id: vehicleModels._id }).from(vehicleModels).where(eq(vehicleModels._id, idOrNotFound(input.vehicleModelId, "Vehicle model not found"))).limit(1);
      if (!model) throw new ValidationError({ vehicleModelId: ["Vehicle model not found"] });
    }
    const productIds = [...new Set(hotspots.map((spot) => spot.productId.toLowerCase()))];
    if (productIds.length) {
      const found = await tx.select({ id: products._id }).from(products).where(inArray(products._id, productIds));
      const known = new Set(found.map((row) => row.id));
      const { problems, add } = problemsBag();
      hotspots.forEach((spot, index) => {
        if (!known.has(spot.productId.toLowerCase())) add(`hotspots.${index}.productId`, "Product not found");
      });
      failIf(problems);
    }
    const values = { title: clean(input.title), vehicleModelId: input.vehicleModelId ? input.vehicleModelId.toLowerCase() : null, imageUrl: clean(input.imageUrl), note: textOrNull(input.note) };
    let rowId: string;
    if (id) {
      rowId = idOrNotFound(id, "Diagram not found");
      const [row] = await tx.update(partDiagrams).set({ ...values, updatedAt: new Date() }).where(eq(partDiagrams._id, rowId)).returning({ id: partDiagrams._id });
      if (!row) throw new NotFoundError("Diagram not found");
      await tx.update(partDiagramHotspots).set({ status: "void", updatedAt: new Date() }).where(and(eq(partDiagramHotspots.diagramId, rowId), eq(partDiagramHotspots.status, "active")));
    } else {
      rowId = newId();
      await tx.insert(partDiagrams).values({ _id: rowId, ...values });
    }
    if (hotspots.length) {
      await tx.insert(partDiagramHotspots).values(
        hotspots.map((spot, index) => ({
          _id: newId(),
          diagramId: rowId,
          callout: clean(spot.callout),
          x: Math.round(spot.x * 10000) / 10000,
          y: Math.round(spot.y * 10000) / 10000,
          productId: spot.productId.toLowerCase(),
          note: textOrNull(spot.note),
          position: index,
        })),
      );
    }
    return rowId;
  });
  return readDiagram(diagramId, viewer);
}

export async function setDiagramStatus(id: string, status: "active" | "archived", viewer: AutoPartsViewer): Promise<DiagramView> {
  requireAny(viewer, WRITE_CATALOGUE);
  const [row] = await db.update(partDiagrams).set({ status, updatedAt: new Date() }).where(eq(partDiagrams._id, idOrNotFound(id, "Diagram not found"))).returning({ id: partDiagrams._id });
  if (!row) throw new NotFoundError("Diagram not found");
  return readDiagram(row.id, viewer);
}

export interface ShelfLabelItem {
  productId: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  price: number;
  /** The bin at the branch ("A-01-03"); null when the branch has none for it. */
  bin: string | null;
  fits: string;
  /** BT HP2 (D-750, D-777's label): the part's condition and spec line ("10W-40 · API SN"), from its specification. */
  condition: PartCondition | null;
  spec: string;
}

/** The shelf/bin labels of some parts at a branch (at most 200). */
export async function shelfLabelItems(productIds: readonly string[], locationId: string, viewer: AutoPartsViewer): Promise<ShelfLabelItem[]> {
  requireAny(viewer, ["products.view", "inventory.view"]);
  requireBranch(viewer, locationId);
  const ids = [...new Set(productIds.map((id) => idOrNotFound(id, "Product not found")))].slice(0, 200);
  if (ids.length === 0) return [];
  const rows = await db.select({ id: products._id, name: products.name, sku: products.sku, barcode: products.barcode, price: products.price }).from(products).where(inArray(products._id, ids));
  const levels = await db
    .select({ productId: stockLevels.productId, bin: stockLevels.bin })
    .from(stockLevels)
    .where(and(eq(stockLevels.locationId, locationId.toLowerCase()), inArray(stockLevels.productId, ids)));
  const binOf = new Map<string, string>();
  for (const level of levels) if (level.bin && !binOf.has(level.productId)) binOf.set(level.productId, level.bin);
  const fits = await fitmentSummaryOf(ids);
  const specs = await partSpecSummaries(ids);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids
    .map((id) => byId.get(id))
    .filter((row): row is NonNullable<typeof row> => Boolean(row))
    .map((row) => ({ productId: row.id, name: row.name, sku: row.sku ?? null, barcode: row.barcode ?? null, price: Number(row.price), bin: binOf.get(row.id) ?? null, fits: fits.get(row.id) ?? "", condition: specs.get(row.id)?.condition ?? null, spec: specs.get(row.id)?.spec ?? "" }))
    .sort((a, b) => (a.bin ?? "~").localeCompare(b.bin ?? "~") || a.name.localeCompare(b.name));
}

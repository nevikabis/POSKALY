import { and, desc, eq, gte, inArray, lt, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customerVehicles, saleLines, serviceJobs, saleReturnLines, saleReturns, sales, VEHICLE_RETURN_REASONS, vehicleLineLinks, vehicleModels, type VehicleReturnReason } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { newId } from "@/lib/ids";
import { failIf, idOrNotFound, isDay, problemsBag, requireAny, requireBranch, shopToday, type AutoPartsViewer } from "@/lib/auto-parts/auto-parts-access";
import { vehicleModelLabel } from "@/lib/auto-parts/fitment/fitment-rules";
import { recordOdometerIn } from "./customer-vehicles";

/**
 * BT P Auto Parts (D-777): the vehicle chosen on a sale's lines, a return's lines and a service job (`vehicle_line_links`):
 * a customer's vehicle, a vehicle model, or both. Written after the document (the till sends it once the sale is saved;
 * the return screen with the return), so the sale and return writers stay as they are. Idempotent: one link per line, a
 * retry answers the same (`linked` 0). The purchase history per vehicle and the wrong-fit demand read them.
 *
 * - A sale: every product line (or the lines named) gets the vehicle; the odometer read at the counter is recorded once
 *   (source `sale`). The vehicle must be the sale's customer's when the sale has one.
 * - A return: the reason (`wrong_fit`, `defective`, `not_needed`, `other`) and the vehicle; a wrong fit needs the vehicle
 *   model (the customer vehicle's, else the one named, else the one the sale's line was sold for).
 * - A service job: the vehicle the job is for (the job as a whole), with the odometer when read.
 */

export const LINK_SALES = ["pos.access", "sales.create", "sales.edit"] as const;
export const LINK_RETURNS = ["pos.return", "sales.edit"] as const;

export interface VehiclePick {
  customerVehicleId?: string | null;
  vehicleModelId?: string | null;
}

interface ResolvedPick {
  customerVehicleId: string | null;
  vehicleModelId: string | null;
  customerId: string | null;
}

async function resolvePick(tx: Tx, pick: VehiclePick, field = "customerVehicleId"): Promise<ResolvedPick> {
  let customerVehicleId: string | null = null;
  let vehicleModelId: string | null = pick.vehicleModelId ? idOrNotFound(pick.vehicleModelId, "Vehicle model not found") : null;
  let customerId: string | null = null;
  if (pick.customerVehicleId) {
    const [vehicle] = await tx
      .select({ id: customerVehicles._id, customerId: customerVehicles.customerId, modelId: customerVehicles.vehicleModelId })
      .from(customerVehicles)
      .where(eq(customerVehicles._id, idOrNotFound(pick.customerVehicleId, "Vehicle not found")))
      .limit(1);
    if (!vehicle) throw new ValidationError({ [field]: ["Vehicle not found"] });
    customerVehicleId = vehicle.id;
    customerId = vehicle.customerId;
    vehicleModelId ??= vehicle.modelId ?? null;
  }
  if (vehicleModelId) {
    const [model] = await tx.select({ id: vehicleModels._id }).from(vehicleModels).where(eq(vehicleModels._id, vehicleModelId)).limit(1);
    if (!model) throw new ValidationError({ vehicleModelId: ["Vehicle model not found"] });
  }
  return { customerVehicleId, vehicleModelId, customerId };
}

export interface SaleVehicleInput extends VehiclePick {
  odometerKm?: number | null;
  /** Per line; absent: every product line of the sale gets the pick above. */
  lines?: Array<VehiclePick & { saleLineId: string }>;
}

/** Link a sale's lines to the vehicle (once per line). */
export async function linkSaleVehicle(saleId: string, input: SaleVehicleInput, viewer: AutoPartsViewer): Promise<{ linked: number }> {
  requireAny(viewer, LINK_SALES);
  const id = idOrNotFound(saleId, "Sale not found");
  const today = await shopToday();
  if (input.odometerKm !== undefined && input.odometerKm !== null && (!Number.isInteger(input.odometerKm) || input.odometerKm < 0)) throw new ValidationError({ odometerKm: ["Km as a whole number"] });
  return withTransaction("autoParts.lines.sale", async (tx) => {
    const [sale] = await tx.select({ id: sales._id, number: sales.number, customerId: sales.customerId, locationId: sales.locationId, status: sales.status }).from(sales).where(eq(sales._id, id)).limit(1);
    if (!sale) throw new NotFoundError("Sale not found");
    requireBranch(viewer, sale.locationId);
    if (sale.status === "voided") throw new ValidationError({ saleId: ["The sale is voided"] });
    const lines = await tx
      .select({ id: saleLines._id, productId: saleLines.productId, name: saleLines.name, qty: saleLines.qty, amount: saleLines.amount, saleDiscount: saleLines.saleDiscount })
      .from(saleLines)
      .where(eq(saleLines.saleId, sale.id));
    const byId = new Map(lines.map((line) => [line.id, line]));
    const wanted = input.lines?.length
      ? input.lines.map((line) => {
          const found = byId.get(String(line.saleLineId).toLowerCase());
          if (!found) throw new ValidationError({ lines: ["A line is not on this sale"] });
          return { line: found, pick: line as VehiclePick };
        })
      : lines.filter((line) => line.productId).map((line) => ({ line, pick: input as VehiclePick }));
    if (wanted.length === 0) return { linked: 0 };
    let linked = 0;
    const odometerFor = new Set<string>();
    for (const { line, pick } of wanted) {
      if (!pick.customerVehicleId && !pick.vehicleModelId) throw new ValidationError({ customerVehicleId: ["Pick the vehicle or its model"] });
      const resolved = await resolvePick(tx, pick);
      if (resolved.customerId && sale.customerId && resolved.customerId !== sale.customerId) throw new ValidationError({ customerVehicleId: ["The vehicle is another customer's"] });
      const inserted = await tx
        .insert(vehicleLineLinks)
        .values({
          _id: newId(),
          docKind: "sale",
          documentId: sale.id,
          documentNumber: sale.number,
          lineId: line.id,
          productId: line.productId,
          itemName: line.name,
          qty: Number(line.qty),
          amount: Number(line.amount) - Number(line.saleDiscount ?? 0),
          customerId: resolved.customerId ?? sale.customerId ?? null,
          customerVehicleId: resolved.customerVehicleId,
          vehicleModelId: resolved.vehicleModelId,
          odometerKm: input.odometerKm ?? null,
          createdBy: viewer.userId,
        })
        .onConflictDoNothing({ target: [vehicleLineLinks.docKind, vehicleLineLinks.documentId, vehicleLineLinks.lineId] })
        .returning({ id: vehicleLineLinks._id });
      linked += inserted.length;
      if (resolved.customerVehicleId) odometerFor.add(resolved.customerVehicleId);
    }
    if (typeof input.odometerKm === "number") {
      for (const vehicleId of odometerFor) await recordOdometerIn(tx, vehicleId, { readingKm: input.odometerKm, source: "sale", saleId: sale.id }, viewer.userId, today);
    }
    return { linked };
  });
}

export interface ReturnVehicleInput extends VehiclePick {
  reason: VehicleReturnReason;
  lines?: Array<VehiclePick & { returnLineId: string }>;
}

/** Link a return's lines to the vehicle and the reason (once per line). */
export async function linkReturnVehicle(returnId: string, input: ReturnVehicleInput, viewer: AutoPartsViewer): Promise<{ linked: number }> {
  requireAny(viewer, LINK_RETURNS);
  if (!(VEHICLE_RETURN_REASONS as readonly string[]).includes(String(input.reason))) throw new ValidationError({ reason: [`One of ${VEHICLE_RETURN_REASONS.join(", ")}`] });
  const id = idOrNotFound(returnId, "Return not found");
  return withTransaction("autoParts.lines.return", async (tx) => {
    const [ret] = await tx.select({ id: saleReturns._id, number: saleReturns.number, saleId: saleReturns.saleId, customerId: saleReturns.customerId, locationId: saleReturns.locationId }).from(saleReturns).where(eq(saleReturns._id, id)).limit(1);
    if (!ret) throw new NotFoundError("Return not found");
    requireBranch(viewer, ret.locationId);
    const lines = await tx
      .select({ id: saleReturnLines._id, saleLineId: saleReturnLines.saleLineId, productId: saleReturnLines.productId, name: saleReturnLines.name, qty: saleReturnLines.qty, amount: saleReturnLines.amount })
      .from(saleReturnLines)
      .where(eq(saleReturnLines.returnId, ret.id));
    const byId = new Map(lines.map((line) => [line.id, line]));
    const wanted = input.lines?.length
      ? input.lines.map((line) => {
          const found = byId.get(String(line.returnLineId).toLowerCase());
          if (!found) throw new ValidationError({ lines: ["A line is not on this return"] });
          return { line: found, pick: line as VehiclePick };
        })
      : lines.filter((line) => line.productId).map((line) => ({ line, pick: input as VehiclePick }));
    // What each sold line was sold for (a wrong fit falls back to it).
    const soldFor = new Map<string, { customerVehicleId: string | null; vehicleModelId: string | null }>();
    const saleLinks = await tx
      .select({ lineId: vehicleLineLinks.lineId, customerVehicleId: vehicleLineLinks.customerVehicleId, vehicleModelId: vehicleLineLinks.vehicleModelId })
      .from(vehicleLineLinks)
      .where(and(eq(vehicleLineLinks.docKind, "sale"), eq(vehicleLineLinks.documentId, ret.saleId)));
    for (const link of saleLinks) soldFor.set(link.lineId, { customerVehicleId: link.customerVehicleId ?? null, vehicleModelId: link.vehicleModelId ?? null });
    let linked = 0;
    for (const { line, pick } of wanted) {
      const fallback = soldFor.get(line.saleLineId);
      const chosen: VehiclePick = {
        customerVehicleId: pick.customerVehicleId ?? fallback?.customerVehicleId,
        vehicleModelId: pick.vehicleModelId ?? (!pick.customerVehicleId ? fallback?.vehicleModelId : undefined),
      };
      if (!chosen.customerVehicleId && !chosen.vehicleModelId) {
        if (input.lines?.length) throw new ValidationError({ customerVehicleId: ["Pick the vehicle or its model"] });
        continue;
      }
      const resolved = await resolvePick(tx, chosen);
      if (resolved.customerId && ret.customerId && resolved.customerId !== ret.customerId) throw new ValidationError({ customerVehicleId: ["The vehicle is another customer's"] });
      if (input.reason === "wrong_fit" && !resolved.vehicleModelId) throw new ValidationError({ vehicleModelId: ["A wrong fit needs the vehicle's model"] });
      const inserted = await tx
        .insert(vehicleLineLinks)
        .values({
          _id: newId(),
          docKind: "return",
          documentId: ret.id,
          documentNumber: ret.number,
          lineId: line.id,
          productId: line.productId,
          itemName: line.name,
          qty: Number(line.qty),
          amount: Number(line.amount),
          customerId: resolved.customerId ?? ret.customerId ?? null,
          customerVehicleId: resolved.customerVehicleId,
          vehicleModelId: resolved.vehicleModelId,
          returnReason: input.reason,
          createdBy: viewer.userId,
        })
        .onConflictDoNothing({ target: [vehicleLineLinks.docKind, vehicleLineLinks.documentId, vehicleLineLinks.lineId] })
        .returning({ id: vehicleLineLinks._id });
      linked += inserted.length;
    }
    return { linked };
  });
}

/** Link a service job to the vehicle it is for (once), with the odometer when read. */
export async function linkServiceJobVehicle(jobId: string, input: { customerVehicleId: string; odometerKm?: number | null }, viewer: AutoPartsViewer): Promise<{ linked: number }> {
  requireAny(viewer, ["jobs.update", "jobs.create", "jobs.manage"]);
  const id = idOrNotFound(jobId, "Job not found");
  const today = await shopToday();
  return withTransaction("autoParts.lines.job", async (tx) => {
    const [job] = await tx.select({ id: serviceJobs._id, number: serviceJobs.number, customerId: serviceJobs.customerId, locationId: serviceJobs.locationId, itemName: serviceJobs.itemName, price: serviceJobs.price }).from(serviceJobs).where(eq(serviceJobs._id, id)).limit(1);
    if (!job) throw new NotFoundError("Job not found");
    requireBranch(viewer, job.locationId);
    const resolved = await resolvePick(tx, { customerVehicleId: input.customerVehicleId });
    if (job.customerId && resolved.customerId !== job.customerId) throw new ValidationError({ customerVehicleId: ["The vehicle is another customer's"] });
    const inserted = await tx
      .insert(vehicleLineLinks)
      .values({
        _id: newId(),
        docKind: "service_job",
        documentId: job.id,
        documentNumber: job.number,
        lineId: "",
        itemName: job.itemName ?? null,
        amount: job.price === null || job.price === undefined ? null : Number(job.price),
        customerId: resolved.customerId,
        customerVehicleId: resolved.customerVehicleId,
        vehicleModelId: resolved.vehicleModelId,
        odometerKm: input.odometerKm ?? null,
        createdBy: viewer.userId,
      })
      .onConflictDoNothing({ target: [vehicleLineLinks.docKind, vehicleLineLinks.documentId, vehicleLineLinks.lineId] })
      .returning({ id: vehicleLineLinks._id });
    if (typeof input.odometerKm === "number" && resolved.customerVehicleId) {
      await recordOdometerIn(tx, resolved.customerVehicleId, { readingKm: input.odometerKm, source: "service", note: `Job ${job.number}` }, viewer.userId, today);
    }
    return { linked: inserted.length };
  });
}

/** The vehicle a service job was linked to (the job record), null when none. */
export async function serviceJobVehicle(jobId: string, viewer: AutoPartsViewer): Promise<{ customerVehicleId: string | null; label: string | null; odometerKm: number | null } | null> {
  requireAny(viewer, ["jobs.view", "jobs.update", "jobs.create", "jobs.manage"]);
  const id = idOrNotFound(jobId, "Job not found");
  const [job] = await db.select({ locationId: serviceJobs.locationId }).from(serviceJobs).where(eq(serviceJobs._id, id)).limit(1);
  if (!job) throw new NotFoundError("Job not found");
  requireBranch(viewer, job.locationId);
  const [row] = await db
    .select({ customerVehicleId: vehicleLineLinks.customerVehicleId, model: vehicleModels, registration: customerVehicles.registration, vehicleLabel: customerVehicles.label, odometerKm: vehicleLineLinks.odometerKm })
    .from(vehicleLineLinks)
    .leftJoin(vehicleModels, eq(vehicleModels._id, vehicleLineLinks.vehicleModelId))
    .leftJoin(customerVehicles, eq(customerVehicles._id, vehicleLineLinks.customerVehicleId))
    .where(and(eq(vehicleLineLinks.docKind, "service_job"), eq(vehicleLineLinks.documentId, id)))
    .limit(1);
  if (!row) return null;
  return {
    customerVehicleId: row.customerVehicleId ?? null,
    label: [row.vehicleLabel, row.registration, row.model ? vehicleModelLabel(row.model, { engine: false }) : null].filter(Boolean).join(" · ") || null,
    odometerKm: row.odometerKm ?? null,
  };
}

/** The vehicles a sale's lines were sold for (the receipt, the return screen's default). */
export async function saleVehicles(saleId: string, viewer: AutoPartsViewer): Promise<Array<{ saleLineId: string; customerVehicleId: string | null; vehicleModelId: string | null; label: string | null; odometerKm: number | null }>> {
  requireAny(viewer, ["sales.view", "pos.access", "pos.return"]);
  const id = idOrNotFound(saleId, "Sale not found");
  const [sale] = await db.select({ locationId: sales.locationId }).from(sales).where(eq(sales._id, id)).limit(1);
  if (!sale) throw new NotFoundError("Sale not found");
  requireBranch(viewer, sale.locationId);
  const rows = await db
    .select({ lineId: vehicleLineLinks.lineId, customerVehicleId: vehicleLineLinks.customerVehicleId, vehicleModelId: vehicleLineLinks.vehicleModelId, model: vehicleModels, registration: customerVehicles.registration, vehicleLabel: customerVehicles.label, odometerKm: vehicleLineLinks.odometerKm })
    .from(vehicleLineLinks)
    .leftJoin(vehicleModels, eq(vehicleModels._id, vehicleLineLinks.vehicleModelId))
    .leftJoin(customerVehicles, eq(customerVehicles._id, vehicleLineLinks.customerVehicleId))
    .where(and(eq(vehicleLineLinks.docKind, "sale"), eq(vehicleLineLinks.documentId, id)));
  return rows.map((row) => ({
    saleLineId: row.lineId,
    customerVehicleId: row.customerVehicleId ?? null,
    vehicleModelId: row.vehicleModelId ?? null,
    label: [row.vehicleLabel, row.registration, row.model ? vehicleModelLabel(row.model, { engine: false }) : null].filter(Boolean).join(" · ") || null,
    odometerKm: row.odometerKm ?? null,
  }));
}

export interface WrongFitRow {
  make: string;
  model: string;
  /** The customer vehicle's year when known, else the model's range ("2019–2023"). */
  year: string;
  vehicleModelId: string;
  returns: number;
  qty: number;
  amount: number;
  products: Array<{ productId: string | null; name: string; qty: number }>;
}

/** Wrong-fit returns by make, model and year in a period (`from` inclusive, `to` exclusive, business days). */
export async function wrongFitDemand(query: { from: string; to: string; make?: string }, viewer: AutoPartsViewer): Promise<WrongFitRow[]> {
  requireAny(viewer, ["reports.sales", "sales.view", "products.view"]);
  const { problems, add } = problemsBag();
  if (!isDay(query.from)) add("from", "A day as YYYY-MM-DD");
  if (!isDay(query.to)) add("to", "A day as YYYY-MM-DD");
  failIf(problems);
  const where: SQL[] = [
    eq(vehicleLineLinks.docKind, "return"),
    eq(vehicleLineLinks.returnReason, "wrong_fit"),
    gte(vehicleLineLinks.createdAt, new Date(`${query.from}T00:00:00Z`)),
    lt(vehicleLineLinks.createdAt, new Date(`${query.to}T00:00:00Z`)),
  ];
  if (query.make?.trim()) where.push(sql`lower(${vehicleModels.make}) = ${query.make.trim().toLowerCase()}`);
  const rows = await db
    .select({ link: vehicleLineLinks, model: vehicleModels, modelYear: customerVehicles.modelYear })
    .from(vehicleLineLinks)
    .innerJoin(vehicleModels, eq(vehicleModels._id, vehicleLineLinks.vehicleModelId))
    .leftJoin(customerVehicles, eq(customerVehicles._id, vehicleLineLinks.customerVehicleId))
    .where(and(...where))
    .orderBy(desc(vehicleLineLinks.createdAt))
    .limit(5000);
  const groups = new Map<string, WrongFitRow & { returnIds: Set<string>; byProduct: Map<string, { productId: string | null; name: string; qty: number }> }>();
  for (const row of rows) {
    const year = row.modelYear ? String(row.modelYear) : `${row.model.yearFrom}–${row.model.yearTo ?? ""}`;
    const key = `${row.model._id}|${year}`;
    const group = groups.get(key) ?? { make: row.model.make, model: row.model.model, year, vehicleModelId: row.model._id, returns: 0, qty: 0, amount: 0, products: [], returnIds: new Set<string>(), byProduct: new Map() };
    group.returnIds.add(row.link.documentId);
    group.qty += Number(row.link.qty ?? 0);
    group.amount += Number(row.link.amount ?? 0);
    const productKey = row.link.productId ?? row.link.itemName ?? "";
    const product = group.byProduct.get(productKey) ?? { productId: row.link.productId ?? null, name: row.link.itemName ?? "", qty: 0 };
    product.qty += Number(row.link.qty ?? 0);
    group.byProduct.set(productKey, product);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map(({ returnIds, byProduct, ...group }) => ({ ...group, returns: returnIds.size, amount: Math.round(group.amount * 10000) / 10000, products: [...byProduct.values()].sort((a, b) => b.qty - a.qty).slice(0, 5) }))
    .sort((a, b) => b.returns - a.returns || b.qty - a.qty || a.make.localeCompare(b.make));
}

/** The link rows of some sale lines (the core deposit and the fleet's cost read the vehicle a line was sold for). */
export async function vehicleOfSaleLines(saleLineIds: readonly string[]): Promise<Map<string, string | null>> {
  if (saleLineIds.length === 0) return new Map();
  const rows = await db
    .select({ lineId: vehicleLineLinks.lineId, customerVehicleId: vehicleLineLinks.customerVehicleId })
    .from(vehicleLineLinks)
    .where(and(eq(vehicleLineLinks.docKind, "sale"), inArray(vehicleLineLinks.lineId, [...saleLineIds])));
  return new Map(rows.map((row) => [row.lineId, row.customerVehicleId ?? null]));
}

/** A return by its number (the wrong-fit page records its reason): its lines, and what each was sold for and already says. */
export async function findReturnForVehicle(number: string, viewer: AutoPartsViewer) {
  requireAny(viewer, LINK_RETURNS);
  const wanted = number.trim();
  if (!wanted) throw new ValidationError({ number: ["Type the return's number"] });
  const [ret] = await db.select().from(saleReturns).where(sql`lower(${saleReturns.number}) = ${wanted.toLowerCase()}`).limit(1);
  if (!ret) throw new NotFoundError("Return not found");
  requireBranch(viewer, ret.locationId);
  const lines = await db.select().from(saleReturnLines).where(eq(saleReturnLines.returnId, ret._id));
  const links = await db
    .select({ docKind: vehicleLineLinks.docKind, lineId: vehicleLineLinks.lineId, vehicleModelId: vehicleLineLinks.vehicleModelId, customerVehicleId: vehicleLineLinks.customerVehicleId, returnReason: vehicleLineLinks.returnReason })
    .from(vehicleLineLinks)
    .where(sql`(${vehicleLineLinks.docKind} = 'sale' and ${vehicleLineLinks.documentId} = ${ret.saleId}) or (${vehicleLineLinks.docKind} = 'return' and ${vehicleLineLinks.documentId} = ${ret._id})`);
  const sold = new Map(links.filter((link) => link.docKind === "sale").map((link) => [link.lineId, link]));
  const said = new Map(links.filter((link) => link.docKind === "return").map((link) => [link.lineId, link]));
  return {
    id: ret._id,
    number: ret.number,
    saleId: ret.saleId,
    saleNumber: ret.saleNumber,
    customerId: ret.customerId ?? null,
    lines: lines.map((line) => ({
      id: line._id,
      name: line.name,
      qty: Number(line.qty),
      amount: Number(line.amount),
      soldForModelId: sold.get(line.saleLineId)?.vehicleModelId ?? null,
      soldForVehicleId: sold.get(line.saleLineId)?.customerVehicleId ?? null,
      reason: said.get(line._id)?.returnReason ?? null,
    })),
  };
}

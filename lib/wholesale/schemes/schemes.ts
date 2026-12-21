import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { products, promotions, supplierSchemeProducts, supplierSchemes, type SupplierSchemeKind, type SupplierSchemeStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "../../api/errors";
import { audit, auditCreate } from "../../audit";
import { isValidId, newId } from "../../ids";
import { readPromotionRules } from "../../marketing/promotions/promotion-rules";
import { promotionsSwitchedOn, PROMOTIONS_OFF_MESSAGE } from "../../marketing/promotion-switch";
import { findSupplierForPurchase } from "../../suppliers/suppliers";
import { assertSchemePermission, assertSchemesOn, SCHEME_MANAGE_PERMISSION, SCHEME_VIEW_PERMISSION, type SchemeActor, type SchemeViewer } from "./scheme-access";
import { freeUnitsToAdd, offerWindowOf, schemeInputProblems, schemeOfferOf, shopShareOf, type FreeGoodsHint, type SchemeInput } from "./scheme-rules";

/**
 * BT W3 Wholesale (D-765; 04-wholesale "Free goods & scheme settlement"): a supplier's scheme. Made with the offer the
 * till gives it by (a `promotions` row the scheme owns, stacked on the shop's own offers), in one transaction: the offer
 * exists exactly while the scheme does. Ending or cancelling a scheme switches its offer off; what was already given stays
 * accrued and claimable (scheme-claims.ts). The offer names the scheme's products and runs over its period.
 *
 * Offers must be on (Settings → Marketing "Promotions"): the till reads the scheme through them, so a scheme made while
 * they are off would give nothing; the refusal says so.
 */

export interface SchemeView {
  id: string;
  name: string;
  supplier: { id: string; name: string };
  kind: SupplierSchemeKind;
  buyQty: number | null;
  getQty: number | null;
  ratePercent: number | null;
  supplierSharePercent: number;
  shopSharePercent: number;
  startsOn: string;
  endsOn: string;
  status: SupplierSchemeStatus;
  promotionId: string | null;
  products: Array<{ id: string; name: string }>;
  note: string | null;
  createdAt: string;
}

type SchemeRow = typeof supplierSchemes.$inferSelect;

async function viewsOf(rows: SchemeRow[]): Promise<SchemeView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row._id);
  const covered = await db
    .select({ schemeId: supplierSchemeProducts.schemeId, id: products._id, name: products.name })
    .from(supplierSchemeProducts)
    .innerJoin(products, eq(products._id, supplierSchemeProducts.productId))
    .where(inArray(supplierSchemeProducts.schemeId, ids))
    .orderBy(asc(products.name));
  const supplierNames = new Map<string, string>();
  for (const supplierId of new Set(rows.map((row) => row.supplierId))) supplierNames.set(supplierId, (await findSupplierForPurchase(supplierId))?.name ?? "");
  return rows.map((row) => ({
    id: row._id,
    name: row.name,
    supplier: { id: row.supplierId, name: supplierNames.get(row.supplierId) ?? "" },
    kind: row.kind,
    buyQty: row.buyQty ?? null,
    getQty: row.getQty ?? null,
    ratePercent: row.ratePercent ?? null,
    supplierSharePercent: row.supplierSharePercent,
    shopSharePercent: row.shopSharePercent,
    startsOn: row.startsOn,
    endsOn: row.endsOn,
    status: row.status,
    promotionId: row.promotionId ?? null,
    products: covered.filter((entry) => entry.schemeId === row._id).map((entry) => ({ id: entry.id, name: entry.name })),
    note: row.note ?? null,
    createdAt: row.createdAt.toISOString(),
  }));
}

async function schemeRow(id: string): Promise<SchemeRow> {
  if (!isValidId(id)) throw new NotFoundError("Scheme");
  const [row] = await db.select().from(supplierSchemes).where(eq(supplierSchemes._id, id.toLowerCase())).limit(1);
  if (!row) throw new NotFoundError("Scheme");
  return row;
}

/** Makes a scheme and its offer. 400 for a bad field, an unknown or archived supplier or product, or offers switched off. */
export async function createSupplierScheme(input: SchemeInput, actor: SchemeActor): Promise<SchemeView> {
  await assertSchemesOn();
  assertSchemePermission(actor, SCHEME_MANAGE_PERMISSION, "make supplier schemes");
  const productIds = (input.productIds ?? []).map((id) => String(id).toLowerCase());
  const errors = schemeInputProblems({ ...input, productIds });
  if (!isValidId(input.supplierId)) (errors.supplierId ??= []).push("Choose a supplier");
  if (productIds.some((id) => !isValidId(id))) (errors.productIds ??= []).push("Choose products from the list");
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const supplier = await findSupplierForPurchase(input.supplierId);
  if (!supplier || !supplier.isActive) throw new ValidationError({ supplierId: ["Choose an active supplier"] });
  const found = await db.select({ id: products._id }).from(products).where(inArray(products._id, productIds));
  if (found.length !== productIds.length) throw new ValidationError({ productIds: ["A product was not found"] });
  if (!(await promotionsSwitchedOn())) throw new ValidationError(`${PROMOTIONS_OFF_MESSAGE}: the till gives a scheme as an offer, so turn them on first`);

  const terms = {
    kind: input.kind,
    buyQty: input.kind === "free_goods" ? Number(input.buyQty) : null,
    getQty: input.kind === "free_goods" ? Number(input.getQty) : null,
    ratePercent: input.kind === "rate" ? Number(input.ratePercent) : null,
    supplierSharePercent: Number(input.supplierSharePercent),
  };
  const name = input.name.trim();
  const offer = schemeOfferOf(terms);
  const window = offerWindowOf(input.startsOn, input.endsOn);
  const now = new Date();
  const schemeId = newId();
  const promotionId = newId();
  await withTransaction("wholesale.scheme.create", async (tx) => {
    await tx.insert(promotions).values({
      _id: promotionId,
      name: `Scheme: ${name}`,
      receiptLabel: terms.kind === "free_goods" ? `${name} (free)` : name,
      type: offer.type,
      rules: offer.rules as unknown as Record<string, unknown>,
      targets: { productIds },
      excludes: {},
      eligibility: { everyone: true },
      locationIds: [],
      schedule: null,
      isActive: true,
      startsAt: window.startsAt,
      endsAt: window.endsAt,
      createdBy: null,
      createdAt: now,
      updatedAt: now,
    });
    await tx.insert(supplierSchemes).values({
      _id: schemeId,
      name,
      supplierId: supplier.id.toLowerCase(),
      kind: terms.kind,
      buyQty: terms.buyQty,
      getQty: terms.getQty,
      ratePercent: terms.ratePercent,
      supplierSharePercent: terms.supplierSharePercent,
      shopSharePercent: shopShareOf(terms.supplierSharePercent),
      startsOn: input.startsOn,
      endsOn: input.endsOn,
      promotionId,
      status: "active",
      note: input.note?.trim() || null,
      createdBy: actor.userId && isValidId(actor.userId) ? actor.userId.toLowerCase() : null,
      createdAt: now,
      updatedAt: now,
    });
    await tx.insert(supplierSchemeProducts).values(productIds.map((productId) => ({ _id: newId(), schemeId, productId, createdAt: now })));
  });
  await auditCreate(actor.audit, "purchase", schemeId, { kind: "supplier_scheme", supplier: supplier.name, scheme: terms.kind, supplierShare: terms.supplierSharePercent, products: productIds.length }, name);
  return (await viewsOf([await schemeRow(schemeId)]))[0]!;
}

export async function listSupplierSchemes(
  query: { supplierId?: string; status?: SupplierSchemeStatus | "all" },
  viewer: SchemeViewer,
): Promise<{ schemes: SchemeView[] }> {
  await assertSchemesOn();
  assertSchemePermission(viewer, SCHEME_VIEW_PERMISSION, "see supplier schemes");
  const rows = await db
    .select()
    .from(supplierSchemes)
    .where(
      and(
        query.supplierId && isValidId(query.supplierId) ? eq(supplierSchemes.supplierId, query.supplierId.toLowerCase()) : undefined,
        query.status && query.status !== "all" ? eq(supplierSchemes.status, query.status) : undefined,
      ),
    )
    .orderBy(desc(supplierSchemes.startsOn), desc(sql`${supplierSchemes._id} collate "C"`))
    .limit(500);
  return { schemes: await viewsOf(rows) };
}

export async function getSupplierScheme(id: string, viewer: SchemeViewer): Promise<SchemeView> {
  await assertSchemesOn();
  assertSchemePermission(viewer, SCHEME_VIEW_PERMISSION, "see supplier schemes");
  return (await viewsOf([await schemeRow(id)]))[0]!;
}

/**
 * Ends a scheme early (`ended`) or cancels it (`cancelled`): its offer is switched off in the same transaction, so the
 * till stops giving it. What was given before stays accrued. 409 once it is no longer active.
 */
export async function closeSupplierScheme(id: string, to: "ended" | "cancelled", actor: SchemeActor, note?: string | null): Promise<SchemeView> {
  await assertSchemesOn();
  assertSchemePermission(actor, SCHEME_MANAGE_PERMISSION, "end supplier schemes");
  const row = await schemeRow(id);
  if (row.status !== "active") throw new ConflictError(`This scheme was already ${row.status}`);
  const now = new Date();
  await withTransaction("wholesale.scheme.close", async (tx) => {
    const [moved] = await tx
      .update(supplierSchemes)
      .set({ status: to, note: note?.trim() || row.note, updatedAt: now })
      .where(and(eq(supplierSchemes._id, row._id), eq(supplierSchemes.status, "active")))
      .returning({ id: supplierSchemes._id });
    if (!moved) throw new ConflictError("This scheme changed meanwhile");
    if (row.promotionId) await tx.update(promotions).set({ isActive: false, updatedAt: now }).where(eq(promotions._id, row.promotionId));
  });
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "purchase",
    resourceId: row._id,
    resourceName: row.name,
    changes: { before: { status: row.status }, after: { status: to }, fields: ["status"], summary: `Supplier scheme ${row.name} ${to}` },
  });
  return (await viewsOf([await schemeRow(row._id)]))[0]!;
}

/** The schemes behind these offers (the sale's hook reads it): by offer id. */
export async function schemesByPromotion(promotionIds: readonly string[], executor: Executor = db): Promise<Map<string, SchemeRow>> {
  const ids = [...new Set(promotionIds.filter(isValidId))];
  if (ids.length === 0) return new Map();
  const rows = await executor.select().from(supplierSchemes).where(inArray(supplierSchemes.promotionId, ids));
  return new Map(rows.map((row) => [row.promotionId!, row]));
}

/** The free units the till could add to finish each active buy X get Y scheme's next set. */
export async function freeGoodsHintsForCart(locationId: string, lines: ReadonlyArray<{ productId: string; qty: number }>): Promise<FreeGoodsHint[]> {
  const units = new Map<string, number>();
  for (const { productId, qty } of lines) {
    if (!isValidId(productId) || qty < 1) continue;
    const id = productId.toLowerCase();
    units.set(id, (units.get(id) ?? 0) + Math.floor(qty + 1e-9));
  }
  if (units.size === 0 || !(await promotionsSwitchedOn())) return [];

  const now = new Date();
  const rows = await db
    .select({
      schemeId: supplierSchemes._id,
      schemeName: supplierSchemes.name,
      rules: promotions.rules,
      productId: products._id,
      productName: products.name,
    })
    .from(supplierSchemeProducts)
    .innerJoin(supplierSchemes, eq(supplierSchemes._id, supplierSchemeProducts.schemeId))
    .innerJoin(promotions, eq(promotions._id, supplierSchemes.promotionId))
    .innerJoin(products, eq(products._id, supplierSchemeProducts.productId))
    .where(and(
      inArray(supplierSchemeProducts.productId, [...units.keys()]),
      eq(supplierSchemes.kind, "free_goods"),
      eq(supplierSchemes.status, "active"),
      eq(promotions.isActive, true),
      eq(promotions.type, "buy_x_get_y"),
      or(isNull(promotions.startsAt), lte(promotions.startsAt, now)),
      or(isNull(promotions.endsAt), gt(promotions.endsAt, now)),
      or(isNull(promotions.locationIds), sql`cardinality(${promotions.locationIds}) = 0`, sql`${locationId} = any(${promotions.locationIds})`),
    ))
    .orderBy(asc(promotions.endsAt), asc(supplierSchemes._id), asc(products.name), asc(products._id));

  // The promotion counts all of its eligible products toward the same set.
  const schemes = new Map<string, { row: (typeof rows)[number]; qty: number }>();
  for (const row of rows) {
    const qty = units.get(row.productId) ?? 0;
    const existing = schemes.get(row.schemeId);
    if (existing) existing.qty += qty;
    else schemes.set(row.schemeId, { row, qty });
  }

  const hints = new Map<string, FreeGoodsHint>();
  for (const { row, qty } of schemes.values()) {
    if (hints.has(row.productId)) continue;
    const rules = readPromotionRules("buy_x_get_y", row.rules);
    if (rules?.percentOff !== 100) continue;
    const freeQty = freeUnitsToAdd(qty, rules.buyQty, rules.getQty);
    if (freeQty > 0) hints.set(row.productId, { productId: row.productId, productName: row.productName, schemeName: row.schemeName, freeQty });
  }
  return [...hints.values()];
}

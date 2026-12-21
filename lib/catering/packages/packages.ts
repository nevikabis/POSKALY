import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { categories, ctrPackageItems, ctrPackageSections, ctrPackages, productVariants, products, type CateringPackageStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { newId } from "@/lib/ids";
import { insertProductRows } from "@/lib/products/product-store";
import { CATERING_KEYS, CATERING_READERS, failIf, idOrNotFound, requireCatering, round4, textOrNull, type CateringActor } from "../catering-actor";
import { packageProblems, type PackageInput } from "./package-rules";

/**
 * BT C1 Catering (D-805; 19-catering.md §৪): menu packages. `catering.view` reads them; `catering.manage` makes, changes and
 * archives them (never deletes: a session's menu still names an archived one).
 *
 * The bill item: a package sells as one non-stock service product with no recipe (`ctr_packages.product_id`): a quotation
 * and the final bill (C2) carry it as the line, its price per guest times the guests, so a dish is never a sale line and no
 * raw material leaves stock twice (§৫). None chosen: one is made with the package, in the "Packages" category when the shop
 * has one. A chosen one must be a service product that keeps no stock.
 *
 * A save replaces the sections and dishes as sent: a section or a dish sent with its id is changed in place (a session's
 * menu keeps pointing at it), one without is new, and one no longer sent is archived.
 */

export interface PackageItemView {
  id: string;
  productId: string;
  productName: string;
  variantId: string | null;
  variantName: string | null;
  portionPerGuest: number;
  extraPrice: number;
}

export interface PackageSectionView {
  id: string;
  name: string;
  minChoose: number;
  maxChoose: number;
  items: PackageItemView[];
}

export interface PackageView {
  id: string;
  name: string;
  description: string | null;
  pricePerGuest: number;
  minGuests: number;
  productId: string;
  productName: string;
  sortOrder: number;
  status: CateringPackageStatus;
  sections: PackageSectionView[];
  updatedAt: string;
}

const PACKAGES_CATEGORY = "packages";

/** Packages with their active sections and dishes (on `executor` when given). */
export async function readPackages(ids: readonly string[] | null, options: { includeArchived?: boolean } = {}, executor: Executor = db): Promise<PackageView[]> {
  const where = and(
    ids ? inArray(ctrPackages._id, [...ids]) : undefined,
    options.includeArchived ? undefined : eq(ctrPackages.status, "active"),
  );
  const rows = await executor
    .select({ pkg: ctrPackages, productName: products.name })
    .from(ctrPackages)
    .leftJoin(products, eq(products._id, ctrPackages.productId))
    .where(where)
    .orderBy(asc(ctrPackages.sortOrder), asc(ctrPackages.name));
  if (rows.length === 0) return [];
  const packageIds = rows.map((row) => row.pkg._id);
  const sections = await executor
    .select()
    .from(ctrPackageSections)
    .where(and(inArray(ctrPackageSections.packageId, packageIds), eq(ctrPackageSections.status, "active")))
    .orderBy(asc(ctrPackageSections.sortOrder));
  const items = await executor
    .select({ item: ctrPackageItems, productName: products.name, variantName: productVariants.name })
    .from(ctrPackageItems)
    .leftJoin(products, eq(products._id, ctrPackageItems.productId))
    .leftJoin(productVariants, eq(productVariants._id, ctrPackageItems.variantId))
    .where(and(inArray(ctrPackageItems.packageId, packageIds), eq(ctrPackageItems.status, "active")))
    .orderBy(asc(ctrPackageItems.sortOrder));
  return rows.map(({ pkg, productName }) => ({
    id: pkg._id,
    name: pkg.name,
    description: pkg.description ?? null,
    pricePerGuest: Number(pkg.pricePerGuest),
    minGuests: pkg.minGuests,
    productId: pkg.productId,
    productName: productName ?? "",
    sortOrder: pkg.sortOrder,
    status: pkg.status,
    updatedAt: pkg.updatedAt.toISOString(),
    sections: sections
      .filter((section) => section.packageId === pkg._id)
      .map((section) => ({
        id: section._id,
        name: section.name,
        minChoose: section.minChoose,
        maxChoose: section.maxChoose,
        items: items
          .filter((row) => row.item.sectionId === section._id)
          .map((row) => ({
            id: row.item._id,
            productId: row.item.productId,
            productName: row.productName ?? "",
            variantId: row.item.variantId ?? null,
            variantName: row.variantName ?? null,
            portionPerGuest: Number(row.item.portionPerGuest),
            extraPrice: Number(row.item.extraPrice),
          })),
      })),
  }));
}

export async function listPackages(actor: CateringActor, options: { includeArchived?: boolean } = {}): Promise<PackageView[]> {
  requireCatering(actor, CATERING_READERS);
  return readPackages(null, options);
}

export async function getPackage(id: string, actor: CateringActor, executor: Executor = db): Promise<PackageView> {
  requireCatering(actor, CATERING_READERS);
  const packageId = idOrNotFound(id, "Package");
  const [found] = await readPackages([packageId], { includeArchived: true }, executor);
  if (!found) throw new NotFoundError("Package");
  return found;
}

/** The dishes sent exist (a variant is the dish's own). */
async function checkDishes(tx: Tx, input: PackageInput): Promise<void> {
  const productIds = [...new Set(input.sections.flatMap((section) => (section.items ?? []).map((item) => item.productId.toLowerCase())))];
  if (productIds.length === 0) return;
  const found = await tx.select({ id: products._id, status: products.status }).from(products).where(inArray(products._id, productIds));
  const known = new Map(found.map((row) => [row.id, row.status]));
  const variantIds = [...new Set(input.sections.flatMap((section) => (section.items ?? []).filter((item) => item.variantId).map((item) => item.variantId!.toLowerCase())))];
  const variants = variantIds.length ? await tx.select({ id: productVariants._id, productId: productVariants.productId }).from(productVariants).where(inArray(productVariants._id, variantIds)) : [];
  const variantOf = new Map(variants.map((row) => [row.id, row.productId]));
  const problems: Record<string, string[]> = {};
  input.sections.forEach((section, index) =>
    (section.items ?? []).forEach((item, itemIndex) => {
      const productId = item.productId.toLowerCase();
      if (!known.has(productId)) (problems[`sections.${index}.items.${itemIndex}.productId`] ??= []).push("Dish not found");
      if (item.variantId && variantOf.get(item.variantId.toLowerCase()) !== productId) (problems[`sections.${index}.items.${itemIndex}.variantId`] ??= []).push("Not this dish's variant");
    }),
  );
  failIf(problems);
}

/**
 * Posmic D-817 (R1): a package's bill item is never sold on its own: not on the till, the counter, a table's menu or the
 * kiosk. It is marked "not for sale" when it is made or chosen, and again on every change of the package (the final bill
 * sells the event product, the quotation is not a sale: neither asks for it to be for sale).
 */
async function keepOffSale(tx: Tx, productId: string): Promise<void> {
  await tx.update(products).set({ notForSale: true, updatedAt: new Date() }).where(and(eq(products._id, productId), eq(products.notForSale, false)));
}

/** The bill item chosen (a service product that keeps no stock), or one made for the package. */
async function billItemOf(tx: Tx, input: PackageInput, name: string): Promise<string> {
  if (input.productId) {
    const productId = input.productId.toLowerCase();
    const [product] = await tx.select({ id: products._id, kind: products.kind, trackStock: products.trackStock }).from(products).where(eq(products._id, productId)).limit(1);
    if (!product) throw new ValidationError({ productId: ["Bill item not found"] });
    if (product.kind !== "service" || product.trackStock) throw new ValidationError({ productId: ["The bill item must be a service that keeps no stock"] });
    await keepOffSale(tx, product.id);
    return product.id;
  }
  const [category] = await tx.select({ id: categories._id }).from(categories).where(sql`lower(${categories.name}) = ${PACKAGES_CATEGORY}`).limit(1);
  const productId = newId();
  await insertProductRows(
    tx,
    productId,
    { name: `${name} (per guest)`, kind: "service", status: "active", trackStock: false, price: round4(input.pricePerGuest), categoryId: category?.id ?? null, notes: "Catering package bill item" },
    new Date(),
  );
  await keepOffSale(tx, productId);
  return productId;
}

/** Writes the sections and dishes as sent; the rest of the package's are archived. */
async function writeSections(tx: Tx, packageId: string, input: PackageInput): Promise<void> {
  const now = new Date();
  const existingSections = await tx.select({ id: ctrPackageSections._id }).from(ctrPackageSections).where(and(eq(ctrPackageSections.packageId, packageId), eq(ctrPackageSections.status, "active")));
  const existingItems = await tx.select({ id: ctrPackageItems._id, sectionId: ctrPackageItems.sectionId }).from(ctrPackageItems).where(and(eq(ctrPackageItems.packageId, packageId), eq(ctrPackageItems.status, "active")));
  const sectionIds = new Set(existingSections.map((row) => row.id));
  const itemIds = new Map(existingItems.map((row) => [row.id, row.sectionId]));
  const keptSections = new Set<string>();
  const keptItems = new Set<string>();
  for (const [sortOrder, section] of input.sections.entries()) {
    const sent = section.id?.toLowerCase() ?? null;
    if (sent && !sectionIds.has(sent)) throw new ValidationError({ [`sections.${sortOrder}.id`]: ["Not this package's section"] });
    const sectionId = sent ?? newId();
    const values = { name: textOrNull(section.name, 80)!, minChoose: section.minChoose, maxChoose: section.maxChoose, sortOrder };
    if (sent) await tx.update(ctrPackageSections).set({ ...values, updatedAt: now }).where(eq(ctrPackageSections._id, sectionId));
    else await tx.insert(ctrPackageSections).values({ _id: sectionId, packageId, ...values });
    keptSections.add(sectionId);
    for (const [itemOrder, item] of (section.items ?? []).entries()) {
      const sentItem = item.id?.toLowerCase() ?? null;
      if (sentItem && itemIds.get(sentItem) !== sectionId) throw new ValidationError({ [`sections.${sortOrder}.items.${itemOrder}.id`]: ["Not this section's dish"] });
      const itemValues = {
        productId: item.productId.toLowerCase(),
        variantId: item.variantId ? item.variantId.toLowerCase() : null,
        portionPerGuest: item.portionPerGuest,
        extraPrice: round4(item.extraPrice ?? 0),
        sortOrder: itemOrder,
      };
      if (sentItem) {
        await tx.update(ctrPackageItems).set({ ...itemValues, updatedAt: now }).where(eq(ctrPackageItems._id, sentItem));
        keptItems.add(sentItem);
      } else {
        const itemId = newId();
        await tx.insert(ctrPackageItems).values({ _id: itemId, packageId, sectionId, ...itemValues });
        keptItems.add(itemId);
      }
    }
  }
  const goneSections = [...sectionIds].filter((id) => !keptSections.has(id));
  const goneItems = [...itemIds.keys()].filter((id) => !keptItems.has(id));
  if (goneItems.length) await tx.update(ctrPackageItems).set({ status: "archived", updatedAt: now }).where(inArray(ctrPackageItems._id, goneItems));
  if (goneSections.length) await tx.update(ctrPackageSections).set({ status: "archived", updatedAt: now }).where(inArray(ctrPackageSections._id, goneSections));
}

async function nameTaken(tx: Tx, name: string, exceptId: string | null): Promise<void> {
  const [clash] = await tx
    .select({ id: ctrPackages._id })
    .from(ctrPackages)
    .where(and(sql`lower(${ctrPackages.name}) = ${name.toLowerCase()}`, eq(ctrPackages.status, "active"), exceptId ? ne(ctrPackages._id, exceptId) : undefined))
    .limit(1);
  if (clash) throw new ValidationError({ name: ["Another package has this name"] });
}

export async function createPackage(input: PackageInput, actor: CateringActor): Promise<PackageView> {
  requireCatering(actor, CATERING_KEYS.manage);
  failIf(packageProblems(input));
  const name = textOrNull(input.name, 120)!;
  const packageId = newId();
  await withTransaction("catering.package.create", async (tx) => {
    await nameTaken(tx, name, null);
    await checkDishes(tx, input);
    const productId = await billItemOf(tx, input, name);
    await tx.insert(ctrPackages).values({
      _id: packageId,
      name,
      description: textOrNull(input.description, 1000),
      pricePerGuest: round4(input.pricePerGuest),
      minGuests: input.minGuests ?? 1,
      productId,
      sortOrder: input.sortOrder ?? 0,
      createdBy: actor.operator.id,
    });
    await writeSections(tx, packageId, input);
    await audit(actor.audit, { action: "CREATE", resource: "cateringPackage", resourceId: packageId, resourceName: name, changes: { after: { pricePerGuest: input.pricePerGuest, sections: input.sections.length }, summary: `Package ${name} created` } }, { tx });
  });
  return getPackage(packageId, actor);
}

export async function updatePackage(id: string, input: PackageInput, actor: CateringActor): Promise<PackageView> {
  requireCatering(actor, CATERING_KEYS.manage);
  const packageId = idOrNotFound(id, "Package");
  failIf(packageProblems(input));
  const name = textOrNull(input.name, 120)!;
  await withTransaction("catering.package.update", async (tx) => {
    const [before] = await tx.select().from(ctrPackages).where(eq(ctrPackages._id, packageId)).limit(1).for("update");
    if (!before) throw new NotFoundError("Package");
    if (before.status !== "active") throw new ConflictError("This package is archived: restore it first");
    await nameTaken(tx, name, packageId);
    await checkDishes(tx, input);
    const productId = input.productId && input.productId.toLowerCase() !== before.productId ? await billItemOf(tx, input, name) : before.productId;
    if (productId) await keepOffSale(tx, productId);
    await tx
      .update(ctrPackages)
      .set({ name, description: textOrNull(input.description, 1000), pricePerGuest: round4(input.pricePerGuest), minGuests: input.minGuests ?? before.minGuests, productId, sortOrder: input.sortOrder ?? before.sortOrder, updatedAt: new Date() })
      .where(eq(ctrPackages._id, packageId));
    await writeSections(tx, packageId, input);
    await audit(
      actor.audit,
      {
        action: "UPDATE",
        resource: "cateringPackage",
        resourceId: packageId,
        resourceName: name,
        changes: { before: { name: before.name, pricePerGuest: Number(before.pricePerGuest), minGuests: before.minGuests }, after: { name, pricePerGuest: input.pricePerGuest, minGuests: input.minGuests ?? before.minGuests }, summary: `Package ${name} changed` },
      },
      { tx },
    );
  });
  return getPackage(packageId, actor);
}

/** Archive (out of new menus; a session's menu keeps it) or restore a package. */
export async function setPackageStatus(id: string, status: CateringPackageStatus, actor: CateringActor): Promise<PackageView> {
  requireCatering(actor, CATERING_KEYS.manage);
  const packageId = idOrNotFound(id, "Package");
  if (status !== "active" && status !== "archived") throw new ValidationError({ status: ["Active or archived"] });
  await withTransaction("catering.package.status", async (tx) => {
    const [before] = await tx.select().from(ctrPackages).where(eq(ctrPackages._id, packageId)).limit(1).for("update");
    if (!before) throw new NotFoundError("Package");
    if (before.status === status) return;
    if (status === "active") await nameTaken(tx, before.name, packageId);
    await tx.update(ctrPackages).set({ status, updatedAt: new Date() }).where(eq(ctrPackages._id, packageId));
    await audit(actor.audit, { action: "STATUS_CHANGE", resource: "cateringPackage", resourceId: packageId, resourceName: before.name, changes: { before: { status: before.status }, after: { status }, summary: `Package ${before.name} ${status === "archived" ? "archived" : "restored"}` } }, { tx });
  });
  return getPackage(packageId, actor);
}

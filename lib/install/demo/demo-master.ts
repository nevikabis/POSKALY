import "server-only";

import { count, eq, type InferInsertModel } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { setUserLocations, setUserRegisters } from "@/lib/access/user-records";
import { newId } from "@/lib/ids";
import { checkCustomerFields, checkGroupFields, checkSupplierFields } from "@/lib/parties/party-validation";
import { writeSearchKeys } from "@/lib/parties/party-store";
import { nameSearchKeys, phoneSearchKeys } from "@/lib/parties/search-keys";
import {
  barcodeRegistry,
  brands,
  categories,
  customerGroups,
  customers,
  kiosks,
  locations,
  products,
  registers,
  roles,
  suppliers,
  taxGroupComponents,
  taxGroups,
  taxRates,
  units,
  users,
  type PartyAddress,
} from "@/lib/pg/schema";
import { runTransaction, type Tx } from "@/lib/pg/transaction";
import { buildBarcodeRegistryEntries } from "@/lib/products/barcode-registry";
import { normalizeProductDocument } from "@/lib/products/product-normalize";
import { insertProductRows } from "@/lib/products/product-store";
import { applyProductDefaults, assertProductDocument, castProductDocument } from "@/lib/products/product-validation";
import { demoId, type DemoShop } from "@/lib/install/demo/demo-shop";

/**
 * The demo's master data into the database: rows with the fixed ids of
 * demo-shop.ts, so every cross-reference (product → category, variant →
 * barcode, customer → group) holds exactly as the data says.
 *
 * Each record first goes through what its MongoDB model did on a save, as the
 * PostgreSQL services do it: a product through the product service's rules
 * (defaults, SKU and barcode normal forms, variant names, price ranges), a
 * customer or supplier through the party rules and its search keys, a group
 * through its folded name. A field the model did not know was dropped by
 * MongoDB and is not written here either. No service runs: these records
 * have no history yet, and the services that would write them stamp a random
 * id. Everything that HAS history — stock, sales, journals — comes later
 * through the services (demo-history.ts).
 *
 * A table that already holds rows is left alone (and its part of the demo is
 * skipped): the demo is written into an empty business, never mixed into a
 * real one. Everything goes in one transaction: a record the database refuses
 * leaves nothing of the demo behind.
 */

export type DemoPart = "organisation" | "catalogue" | "parties";

export interface InsertDemoOptions {
  /** Which parts to write. The wizard's sample data writes the catalogue and the parties only. */
  parts: readonly DemoPart[];
  /** When the records were made (their `createdAt`). */
  at: Date;
  /** Who made them (`createdBy` on customers and suppliers). */
  createdBy?: string | null;
  /**
   * Units that already exist, by name ("Piece", "Kilogram"): the demo's
   * products point at them instead of the demo's own unit ids. The wizard
   * passes the units `installDefaults` made.
   */
  existingUnitIds?: Record<string, string>;
  /** The branch customers are recorded at when the demo's branches are not written. */
  fallbackLocationId?: string | null;
  /** False writes the customers without their phone numbers (a live business's sample). */
  customerPhones?: boolean;
}

export interface InsertDemoResult {
  created: number;
  skipped: string[];
}

type Loose = Record<string, unknown>;

/** The address fields a party's address holds; any other one was dropped by MongoDB's schema. */
const ADDRESS_FIELDS = ["street", "apartment", "city", "state", "postalCode", "country"] as const;

function partyAddress(address: Loose | null | undefined): PartyAddress | null {
  if (!address) return null;
  const kept: Loose = {};
  for (const field of ADDRESS_FIELDS) if (address[field] !== undefined) kept[field] = address[field];
  return Object.keys(kept).length > 0 ? (kept as PartyAddress) : null;
}

/** Whether `table` holds no row yet. */
async function isEmpty(tx: Tx, table: PgTable): Promise<boolean> {
  const [row] = await tx.select({ n: count() }).from(table);
  return Number(row?.n ?? 0) === 0;
}

/**
 * Writes `rows` into `table` when it is empty; returns how many went in (0,
 * and `label` noted as skipped, when it already held rows).
 */
async function insertIntoEmpty<T extends PgTable>(
  tx: Tx,
  label: string,
  table: T,
  rows: ReadonlyArray<InferInsertModel<T>>,
  result: InsertDemoResult,
): Promise<number> {
  if (rows.length === 0) return 0;
  if (!(await isEmpty(tx, table))) {
    result.skipped.push(label);
    return 0;
  }
  await tx.insert(table).values([...rows] as never);
  result.created += rows.length;
  return rows.length;
}

/**
 * A product as the product service saves a new one (lib/products/product-service.ts
 * `createProduct`): defaults, the trims, the normal forms, then the checks,
 * then its rows. `doc._id` is kept; without one it gets a new id. Returns the
 * product as written.
 */
export async function writeProductDocument(tx: Tx, doc: Loose, at: Date): Promise<Loose & { _id: string }> {
  const productId = typeof doc._id === "string" && doc._id ? doc._id : newId();
  const plain = structuredClone(doc) as Loose & { variants?: Loose[] };
  delete plain._id;
  for (const variant of plain.variants ?? []) if (!variant._id) variant._id = newId();
  applyProductDefaults(plain);
  castProductDocument(plain);
  const { duplicateBarcodes } = normalizeProductDocument(plain as never);
  castProductDocument(plain);
  assertProductDocument(plain, duplicateBarcodes.length > 0 ? [["barcode", `Duplicate barcode value: ${duplicateBarcodes.join(", ")}`]] : []);
  await insertProductRows(tx, productId, plain, at);
  return { ...plain, _id: productId };
}

/**
 * A customer as the customer service saves a new one: the schema's setters
 * and checks, then the row and its search keys (the name's, and the phone's
 * when there is one). `doc._id` is kept; without one it gets a new id.
 */
export async function writeCustomerDocument(
  tx: Tx,
  doc: {
    _id?: string;
    name: string;
    phone?: string | null;
    email?: string | null;
    company?: string | null;
    groupId?: string | null;
    taxExempt?: boolean;
    creditLimit?: number;
    tags?: string[];
    isActive?: boolean;
    source?: "pos" | "backoffice" | "import";
    createdBy?: string | null;
    createdLocationId?: string | null;
  },
  at: Date,
): Promise<string> {
  const values: Loose = {
    name: doc.name,
    ...(doc.phone ? { phone: doc.phone } : {}),
    ...(doc.email ? { email: doc.email } : {}),
    ...(doc.company ? { company: doc.company } : {}),
    ...(doc.creditLimit !== undefined ? { creditLimit: doc.creditLimit } : {}),
    ...(doc.source !== undefined ? { source: doc.source } : {}),
  };
  checkCustomerFields(values, { requireAll: true });
  const id = doc._id ?? newId();
  await tx.insert(customers).values({
    _id: id,
    name: values.name as string,
    phone: (values.phone as string | undefined) ?? null,
    email: (values.email as string | undefined) ?? null,
    company: (values.company as string | undefined) ?? null,
    groupId: doc.groupId ?? null,
    taxExempt: doc.taxExempt ?? false,
    creditLimit: (values.creditLimit as number | undefined) ?? 0,
    tags: doc.tags ?? [],
    isActive: doc.isActive ?? true,
    source: (values.source as "pos" | "backoffice" | "import" | undefined) ?? "backoffice",
    createdBy: doc.createdBy ?? null,
    createdLocationId: doc.createdLocationId ?? null,
    createdAt: at,
    updatedAt: at,
  });
  await writeSearchKeys(tx, "customer", id, {
    name: nameSearchKeys(values.name),
    phone: phoneSearchKeys((values.phone as string | undefined) ?? undefined),
  });
  return id;
}

export async function insertDemoMasterData(shop: DemoShop, options: InsertDemoOptions): Promise<InsertDemoResult> {
  return runTransaction("demo.master", (tx) => writeMasterData(tx, shop, options));
}

async function writeMasterData(tx: Tx, shop: DemoShop, options: InsertDemoOptions): Promise<InsertDemoResult> {
  const result: InsertDemoResult = { created: 0, skipped: [] };
  const { at } = options;
  const parts = new Set(options.parts);
  const stamp = { createdAt: at, updatedAt: at };

  if (parts.has("organisation")) {
    await insertIntoEmpty(
      tx,
      "Location",
      locations,
      shop.locations.map((location) => ({
        _id: location._id,
        name: location.name,
        code: location.code,
        address: location.address,
        phone: location.phone,
        receiptFooter: location.receiptFooter ?? null,
        isDefault: location.isDefault,
        isActive: location.isActive,
        sellsAtCounter: location.sellsAtCounter,
        stocksInventory: location.stocksInventory,
        acceptsReturns: location.acceptsReturns,
        ...stamp,
      })),
      result,
    );
    await insertIntoEmpty(
      tx,
      "Register",
      registers,
      shop.registers.map((register) => ({
        _id: register._id,
        locationId: register.locationId,
        name: register.name,
        code: register.code,
        drawerKick: register.drawerKick,
        isActive: register.isActive,
        ...stamp,
      })),
      result,
    );
    const systemRoles = await tx.select({ _id: roles._id, slug: roles.slug }).from(roles).where(eq(roles.isSystem, true));
    const roleIdOf = new Map(systemRoles.map((role) => [role.slug, role._id]));
    const people = shop.users.map((user) => {
      const roleId = roleIdOf.get(user.roleSlug);
      if (!roleId) throw new Error(`The system role "${user.roleSlug}" is missing: create the roles first.`);
      return {
        id: user._id,
        name: user.name,
        email: user.email,
        emailVerified: true,
        roleId,
        isOwner: user.isOwner,
        status: "active" as const,
        jobTitle: user.jobTitle,
        twoFactorEnabled: false,
        ...stamp,
      };
    });
    if ((await insertIntoEmpty(tx, "User", users, people, result)) > 0) {
      // A person's branches and tills are rows of their own.
      for (const user of shop.users) {
        await setUserLocations(tx, user._id, user.locationIds);
        await setUserRegisters(tx, user._id, user.registerIds);
      }
    }
    await insertIntoEmpty(
      tx,
      "Kiosk",
      kiosks,
      shop.kiosks.map((kiosk) => ({
        _id: kiosk._id,
        locationId: kiosk.locationId,
        name: kiosk.name,
        kind: kiosk.kind,
        // An intentional unpaired demo kiosk: never put a device credential in seed data.
        tokenHash: null,
        pairingCodeHash: null,
        pairingExpiresAt: null,
        categoryIds: kiosk.categoryIds,
        defaultLocale: kiosk.defaultLocale,
        active: kiosk.active,
        pairedAt: null,
        lastSeenAt: null,
        revokedAt: null,
        createdBy: options.createdBy ?? null,
        ...stamp,
      })),
      result,
    );
  }

  const unitIds = new Map<string, string>();
  if (parts.has("catalogue")) {
    const ownUnits = shop.units.filter((unit) => {
      const existing = options.existingUnitIds?.[unit.name];
      unitIds.set(unit._id, existing ?? unit._id);
      return !existing;
    });
    await insertIntoEmpty(
      tx,
      "Unit",
      units,
      ownUnits.map((unit) => ({ _id: unit._id, name: unit.name, symbol: unit.symbol, decimals: unit.decimals, isActive: unit.isActive, ...stamp })),
      result,
    );
    await insertIntoEmpty(
      tx,
      "TaxRate",
      taxRates,
      shop.taxRates.map((rate) => ({ _id: rate._id, name: rate.name, code: rate.code, rate: rate.rate, isActive: rate.isActive, ...stamp })),
      result,
    );
    const wroteGroups = await insertIntoEmpty(
      tx,
      "TaxGroup",
      taxGroups,
      shop.taxGroups.map((group) => ({ _id: group._id, name: group.name, code: group.code, isActive: group.isActive, ...stamp })),
      result,
    );
    if (wroteGroups > 0) {
      const components = shop.taxGroups.flatMap((group) =>
        group.components.map((component, position) => ({ taxGroupId: group._id, position, rateId: component.rateId, compound: component.compound })),
      );
      if (components.length > 0) await tx.insert(taxGroupComponents).values(components);
    }
    await insertIntoEmpty(
      tx,
      "Category",
      categories,
      shop.categories.map((category) => ({
        _id: category._id,
        name: category.name,
        slug: category.slug,
        order: category.order,
        parentId: null,
        taxGroupId: category.taxGroupId,
        isActive: category.isActive,
        productCount: category.productCount,
        ...stamp,
      })),
      result,
    );
    await insertIntoEmpty(
      tx,
      "Brand",
      brands,
      shop.brands.map((brand) => ({
        _id: brand._id,
        name: brand.name,
        slug: brand.slug,
        order: brand.order,
        isActive: brand.isActive,
        productCount: brand.productCount,
        ...stamp,
      })),
      result,
    );
  }

  const createdBy = options.createdBy ?? null;
  if (parts.has("parties")) {
    // Before the products: a product's default supplier is a foreign key.
    const supplierRows = shop.suppliers.map(({ key: _key, ...supplier }) => {
      const values: Loose = {
        name: supplier.name,
        code: supplier.code,
        contactName: supplier.contactName,
        phone: supplier.phone,
        email: supplier.email,
        paymentTermsDays: supplier.paymentTermsDays,
        address: partyAddress(supplier.address),
      };
      checkSupplierFields(values, { requireAll: true });
      return { _id: supplier._id, values };
    });
    if (shop.suppliers.length > 0 && !(await isEmpty(tx, suppliers))) {
      result.skipped.push("Supplier");
    } else {
      for (const { _id, values } of supplierRows) {
        await tx.insert(suppliers).values({
          _id,
          name: values.name as string,
          code: values.code as string,
          contactName: values.contactName as string,
          phone: values.phone as string,
          email: values.email as string,
          paymentTermsDays: values.paymentTermsDays as number,
          address: values.address as PartyAddress | null,
          isActive: true,
          createdBy,
          ...stamp,
        });
        await writeSearchKeys(tx, "supplier", _id, {
          name: nameSearchKeys(values.name),
          phone: phoneSearchKeys(values.phone as string),
        });
        result.created += 1;
      }
    }
  }

  if (parts.has("catalogue")) {
    if (shop.products.length > 0 && !(await isEmpty(tx, products))) {
      result.skipped.push("Product");
    } else if (shop.products.length > 0) {
      // The history first receives and sells its ordinary catalogue.  The two
      // CRM2 handset examples are kept as deterministic demo fixtures; their
      // IMEIs are intentionally not passed to the ordinary product writer.
      for (const { no: _no, demoSerials: _demoSerials, trackSerials: _trackSerials, warrantyMonths: _warrantyMonths, ...product } of shop.products) {
        await writeProductDocument(tx, { ...product, unitId: product.unitId ? (unitIds.get(product.unitId) ?? product.unitId) : null } as Loose, at);
        result.created += 1;
      }
      // Barcode uniqueness is the registry's: a barcode not in it could be claimed twice later.
      let n = 0;
      const rows = shop.products.flatMap((product) =>
        buildBarcodeRegistryEntries(product).map((entry) => ({
          _id: demoId("barcode", (n += 1)),
          value: entry.value,
          valueNormalized: entry.valueNormalized,
          productId: product._id,
          variantId: entry.variantId ?? null,
          format: entry.format,
          source: entry.source ?? null,
          active: true,
          ...stamp,
        })),
      );
      await insertIntoEmpty(tx, "BarcodeRegistry", barcodeRegistry, rows, result);
    }
  }

  if (parts.has("parties")) {
    const groups = shop.customerGroups.map((group) => {
      const values: Loose = { name: group.name, description: group.description, discountPercent: 0 };
      checkGroupFields(values, { requireAll: true });
      return {
        _id: group._id,
        name: values.name as string,
        // The folded name the unique key holds, as lib/customers/customer-groups.ts folds it.
        nameKey: String(values.name).trim().toLocaleLowerCase("en"),
        description: values.description as string,
        discountPercent: 0,
        ...stamp,
      };
    });
    await insertIntoEmpty(tx, "CustomerGroup", customerGroups, groups, result);

    const writesBranches = parts.has("organisation");
    if (shop.customers.length > 0 && !(await isEmpty(tx, customers))) {
      result.skipped.push("Customer");
    } else {
      for (const { no: _no, ...customer } of shop.customers) {
        await writeCustomerDocument(
          tx,
          {
            ...customer,
            phone: options.customerPhones === false ? null : customer.phone,
            createdBy,
            createdLocationId: writesBranches ? customer.createdLocationId : (options.fallbackLocationId ?? null),
          },
          at,
        );
        result.created += 1;
      }
    }
  }

  return result;
}


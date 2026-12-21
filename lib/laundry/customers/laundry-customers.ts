import { and, asc, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  customers,
  laundryCustomerAddresses,
  laundryCustomerProfiles,
  laundryPackages,
  LAUNDRY_FINISHES,
  LAUNDRY_PACKAGE_KINDS,
  LAUNDRY_STARCH_LEVELS,
  type LaundryFinish,
  type LaundryPackageKind,
  type LaundryRateJson,
  type LaundryRowStatus,
  type LaundryStarch,
} from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { isUniqueViolation, NotFoundError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import type { JobActor } from "../../service-jobs/job-actor";
import { clean, failIf, idOrNotFound, idOrNull, moneyOrNull, problemsBag, requireKey, textOrNull } from "../laundry-access";

/**
 * BT L Laundry (D-780, 11-laundry.md "Minimum order, packages ও customer preference"): household, hotel and corporate
 * packages (a minimum order of their own, 0 waives it, and a rate card: a price per service), a customer's address book and
 * preferences (starch, fold or hanger, the default service and address, the package they are on). Intake copies them onto
 * the job (garments.ts `laundry_job_profiles`). Packages and addresses are archived, never deleted.
 */

// ── Packages ───────────────────────────────────────────────────────────────────

export interface LaundryPackageView {
  id: string;
  name: string;
  kind: LaundryPackageKind;
  minimumOrder: number | null;
  rates: LaundryRateJson[];
  note: string | null;
  status: LaundryRowStatus;
}

const packageView = (row: typeof laundryPackages.$inferSelect): LaundryPackageView => ({
  id: row._id,
  name: row.name,
  kind: row.kind,
  minimumOrder: row.minimumOrder === null ? null : Number(row.minimumOrder),
  rates: row.rates.map((rate) => ({ service: rate.service, price: Number(rate.price) })),
  note: row.note ?? null,
  status: row.status,
});

export async function listPackages(options: { status?: LaundryRowStatus } = {}): Promise<LaundryPackageView[]> {
  const rows = await getDb().select().from(laundryPackages).where(options.status ? eq(laundryPackages.status, options.status) : undefined).orderBy(asc(laundryPackages.name));
  return rows.map(packageView);
}

export async function readPackage(id: string, executor: Executor = getDb()): Promise<LaundryPackageView> {
  const [row] = await executor.select().from(laundryPackages).where(eq(laundryPackages._id, idOrNotFound(id, "Package"))).limit(1);
  if (!row) throw new NotFoundError("Package");
  return packageView(row);
}

export interface PackageInput {
  name: string;
  kind: LaundryPackageKind;
  minimumOrder?: number | null;
  rates?: Array<{ service: string; price: number }>;
  note?: string | null;
}

/** The problems of a package (pure). */
export function packageProblems(input: PackageInput): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (!clean(input.name)) add("name", "Name the package");
  if (!(LAUNDRY_PACKAGE_KINDS as readonly string[]).includes(input.kind)) add("kind", "Household, hotel or corporate");
  if (input.minimumOrder !== undefined && input.minimumOrder !== null && moneyOrNull(input.minimumOrder) === null) add("minimumOrder", "An amount of at least 0");
  const seen = new Set<string>();
  for (const [index, rate] of (input.rates ?? []).entries()) {
    const service = clean(rate.service).toLowerCase();
    if (!service) add(`rates.${index}.service`, "Name the service");
    else if (seen.has(service)) add(`rates.${index}.service`, "This service is priced twice");
    seen.add(service);
    if (moneyOrNull(rate.price) === null) add(`rates.${index}.price`, "A price of at least 0");
  }
  if ((input.rates ?? []).length > 50) add("rates", "At most 50 services");
  return problems;
}

export async function savePackage(id: string | null, input: PackageInput, actor: JobActor): Promise<LaundryPackageView> {
  requireKey(actor, "jobs.manage", "Changing packages needs access to the service counter's settings");
  failIf(packageProblems(input));
  const values = {
    name: clean(input.name).slice(0, 120),
    kind: input.kind,
    minimumOrder: input.minimumOrder === undefined || input.minimumOrder === null ? null : moneyOrNull(input.minimumOrder),
    rates: (input.rates ?? []).map((rate) => ({ service: clean(rate.service).slice(0, 80), price: moneyOrNull(rate.price) ?? 0 })),
    note: textOrNull(input.note, 500),
    updatedAt: new Date(),
  };
  try {
    const row = await withTransaction("laundry.package.save", async (tx) => {
      if (id) {
        const [updated] = await tx.update(laundryPackages).set(values).where(eq(laundryPackages._id, idOrNotFound(id, "Package"))).returning();
        if (!updated) throw new NotFoundError("Package");
        return updated;
      }
      const [created] = await tx.insert(laundryPackages).values(values).returning();
      return created!;
    });
    await audit(actor.audit, { action: id ? "UPDATE" : "CREATE", resource: "laundryPackage", resourceId: row._id, resourceName: row.name, changes: { after: values } as never });
    return packageView(row);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError({ name: ["A package with this name exists"] });
    throw error;
  }
}

export async function setPackageStatus(id: string, status: LaundryRowStatus, actor: JobActor): Promise<LaundryPackageView> {
  requireKey(actor, "jobs.manage", "Changing packages needs access to the service counter's settings");
  if (status !== "active" && status !== "archived") throw new ValidationError({ status: ["Active or archived"] });
  try {
    const [row] = await getDb().update(laundryPackages).set({ status, updatedAt: new Date() }).where(eq(laundryPackages._id, idOrNotFound(id, "Package"))).returning();
    if (!row) throw new NotFoundError("Package");
    return packageView(row);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError({ status: ["Another active package has this name"] });
    throw error;
  }
}

/** The package's price for a service (any case), or null. */
export function rateFor(pack: Pick<LaundryPackageView, "rates"> | null, service: string): number | null {
  if (!pack) return null;
  const wanted = clean(service).toLowerCase();
  const rate = pack.rates.find((entry) => entry.service.toLowerCase() === wanted);
  return rate ? rate.price : null;
}

// ── Addresses ──────────────────────────────────────────────────────────────────

export interface LaundryAddressView {
  id: string;
  customerId: string;
  label: string;
  address: string;
  area: string | null;
  landmark: string | null;
  phone: string | null;
  status: LaundryRowStatus;
}

const addressView = (row: typeof laundryCustomerAddresses.$inferSelect): LaundryAddressView => ({
  id: row._id,
  customerId: row.customerId,
  label: row.label,
  address: row.address,
  area: row.area ?? null,
  landmark: row.landmark ?? null,
  phone: row.phone ?? null,
  status: row.status,
});

async function assertCustomer(customerId: string, executor: Executor = getDb()): Promise<void> {
  const [row] = await executor.select({ id: customers._id }).from(customers).where(eq(customers._id, customerId)).limit(1);
  if (!row) throw new NotFoundError("Customer");
}

export interface AddressInput {
  label: string;
  address: string;
  area?: string | null;
  landmark?: string | null;
  phone?: string | null;
}

export async function saveAddress(customerIdValue: string, id: string | null, input: AddressInput, actor: JobActor): Promise<LaundryAddressView> {
  requireKey(actor, "customers.edit", "Changing a customer's addresses needs access to edit customers");
  const customerId = idOrNotFound(customerIdValue, "Customer");
  const { problems, add } = problemsBag();
  const label = clean(input.label).slice(0, 60);
  const address = clean(input.address).slice(0, 500);
  if (!label) add("label", "Name it: Home, Office, …");
  if (!address) add("address", "Write the address");
  failIf(problems);
  await assertCustomer(customerId);
  const values = { label, address, area: textOrNull(input.area, 120), landmark: textOrNull(input.landmark, 200), phone: textOrNull(input.phone, 40), updatedAt: new Date() };
  const db = getDb();
  if (id) {
    const [row] = await db
      .update(laundryCustomerAddresses)
      .set(values)
      .where(and(eq(laundryCustomerAddresses._id, idOrNotFound(id, "Address")), eq(laundryCustomerAddresses.customerId, customerId)))
      .returning();
    if (!row) throw new NotFoundError("Address");
    return addressView(row);
  }
  const [row] = await db.insert(laundryCustomerAddresses).values({ customerId, ...values }).returning();
  return addressView(row!);
}

export async function setAddressStatus(customerIdValue: string, id: string, status: LaundryRowStatus, actor: JobActor): Promise<LaundryAddressView> {
  requireKey(actor, "customers.edit", "Changing a customer's addresses needs access to edit customers");
  if (status !== "active" && status !== "archived") throw new ValidationError({ status: ["Active or archived"] });
  const customerId = idOrNotFound(customerIdValue, "Customer");
  const [row] = await getDb()
    .update(laundryCustomerAddresses)
    .set({ status, updatedAt: new Date() })
    .where(and(eq(laundryCustomerAddresses._id, idOrNotFound(id, "Address")), eq(laundryCustomerAddresses.customerId, customerId)))
    .returning();
  if (!row) throw new NotFoundError("Address");
  return addressView(row);
}

// ── A customer's laundry profile ───────────────────────────────────────────────

export interface LaundryCustomerView {
  customerId: string;
  package: LaundryPackageView | null;
  starch: LaundryStarch | null;
  finish: LaundryFinish | null;
  defaultService: string | null;
  defaultAddressId: string | null;
  note: string | null;
  addresses: LaundryAddressView[];
}

export async function readLaundryCustomer(customerIdValue: string, executor: Executor = getDb()): Promise<LaundryCustomerView> {
  const customerId = idOrNotFound(customerIdValue, "Customer");
  await assertCustomer(customerId, executor);
  const [profile] = await executor.select().from(laundryCustomerProfiles).where(eq(laundryCustomerProfiles.customerId, customerId)).limit(1);
  const addresses = await executor
    .select()
    .from(laundryCustomerAddresses)
    .where(and(eq(laundryCustomerAddresses.customerId, customerId), eq(laundryCustomerAddresses.status, "active")))
    .orderBy(asc(laundryCustomerAddresses.label));
  const pack = profile?.packageId ? await readPackage(profile.packageId, executor).catch(() => null) : null;
  return {
    customerId,
    package: pack,
    starch: profile?.starch ?? null,
    finish: profile?.finish ?? null,
    defaultService: profile?.defaultService ?? null,
    defaultAddressId: profile?.defaultAddressId ?? null,
    note: profile?.note ?? null,
    addresses: addresses.map(addressView),
  };
}

export interface LaundryCustomerInput {
  packageId?: string | null;
  starch?: LaundryStarch | null;
  finish?: LaundryFinish | null;
  defaultService?: string | null;
  defaultAddressId?: string | null;
  note?: string | null;
}

export async function saveLaundryCustomer(customerIdValue: string, input: LaundryCustomerInput, actor: JobActor): Promise<LaundryCustomerView> {
  requireKey(actor, "customers.edit", "Changing a customer's preferences needs access to edit customers");
  const customerId = idOrNotFound(customerIdValue, "Customer");
  const { problems, add } = problemsBag();
  if (input.starch !== undefined && input.starch !== null && !(LAUNDRY_STARCH_LEVELS as readonly string[]).includes(input.starch)) add("starch", "None, light, medium or heavy");
  if (input.finish !== undefined && input.finish !== null && !(LAUNDRY_FINISHES as readonly string[]).includes(input.finish)) add("finish", "Folded or on a hanger");
  failIf(problems);
  const packageId = input.packageId === undefined ? undefined : idOrNull(input.packageId, "packageId");
  const defaultAddressId = input.defaultAddressId === undefined ? undefined : idOrNull(input.defaultAddressId, "defaultAddressId");
  await withTransaction("laundry.customer.save", async (tx) => {
    await assertCustomer(customerId, tx);
    if (packageId) {
      const [pack] = await tx.select({ status: laundryPackages.status }).from(laundryPackages).where(eq(laundryPackages._id, packageId)).limit(1);
      if (!pack || pack.status !== "active") throw new ValidationError({ packageId: ["No such active package"] });
    }
    if (defaultAddressId) {
      const [address] = await tx
        .select({ id: laundryCustomerAddresses._id })
        .from(laundryCustomerAddresses)
        .where(and(eq(laundryCustomerAddresses._id, defaultAddressId), eq(laundryCustomerAddresses.customerId, customerId), eq(laundryCustomerAddresses.status, "active")))
        .limit(1);
      if (!address) throw new ValidationError({ defaultAddressId: ["Not one of this customer's addresses"] });
    }
    const patch = {
      ...(packageId !== undefined ? { packageId } : {}),
      ...(input.starch !== undefined ? { starch: input.starch } : {}),
      ...(input.finish !== undefined ? { finish: input.finish } : {}),
      ...(input.defaultService !== undefined ? { defaultService: textOrNull(input.defaultService, 80) } : {}),
      ...(defaultAddressId !== undefined ? { defaultAddressId } : {}),
      ...(input.note !== undefined ? { note: textOrNull(input.note, 500) } : {}),
      updatedAt: new Date(),
    };
    await tx
      .insert(laundryCustomerProfiles)
      .values({ customerId, ...patch })
      .onConflictDoUpdate({ target: [laundryCustomerProfiles.customerId], set: patch });
  });
  await audit(actor.audit, { action: "UPDATE", resource: "customer" as never, resourceId: customerId, changes: { after: { laundry: input } } as never });
  return readLaundryCustomer(customerId);
}

/** How many customers are on each package (the packages page's count). */
export async function packageMembers(): Promise<Record<string, number>> {
  const rows = await getDb()
    .select({ packageId: laundryCustomerProfiles.packageId, count: sql<number>`count(*)::int` })
    .from(laundryCustomerProfiles)
    .where(sql`${laundryCustomerProfiles.packageId} is not null`)
    .groupBy(laundryCustomerProfiles.packageId);
  return Object.fromEntries(rows.map((row) => [String(row.packageId), Number(row.count)]));
}

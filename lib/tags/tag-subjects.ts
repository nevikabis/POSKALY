import { eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, fixedAssets, jobLines, memberships, products, resources, serviceJobs, users as staff } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { isValidId } from "../ids";

/**
 * BT Wave 1 Lane S (D-778): what a tag stands for, read live when it is scanned. A reader per subject type answers the
 * subject's label, a detail line, its status and where the back office shows it; a type with no reader (or a subject gone)
 * answers the label the tag kept when it was issued.
 *
 * Core reads `customer`, `membership`, `job`, `job_line`, `resource`, `fixed_asset`, `product` and `staff`. Wave 2 registers
 * its own (`registerTagSubject("garment", …)` in Laundry's module, `room_booking` in Hotel's) at load, the way accounting
 * events are registered: the registry itself never imports a type's code.
 */

export interface TagSubjectView {
  type: string;
  id: string | null;
  label: string;
  detail: string | null;
  /** The subject's own status word (`active`, `expired`, `received`…), when it has one. */
  status: string | null;
  locationId: string | null;
  /** The back office page, without the locale and handle (`/customers/<id>`); null: none. */
  href: string | null;
  /** The subject's customer, when it has one (a membership's, a job's): the till opens the customer from a scan. */
  customerId: string | null;
}

export type TagSubjectReader = (id: string, executor: Executor) => Promise<TagSubjectView | null>;

const readers = new Map<string, TagSubjectReader>();

/** Registers (or replaces) the reader of one subject type. */
export function registerTagSubject(type: string, reader: TagSubjectReader): void {
  readers.set(type, reader);
}

export function tagSubjectTypes(): string[] {
  return [...readers.keys()].sort();
}

export function hasTagSubjectReader(type: string): boolean {
  return readers.has(type);
}

/** The subject live; null when the type has no reader, the id is not one, or the subject is not there. */
export async function readTagSubject(type: string, id: string | null, executor: Executor = db): Promise<TagSubjectView | null> {
  if (!id || !isValidId(id)) return null;
  const reader = readers.get(type);
  if (!reader) return null;
  return reader(id.toLowerCase(), executor);
}

const view = (type: string, id: string, fields: Partial<TagSubjectView> & { label: string }): TagSubjectView => ({
  type,
  id,
  detail: null,
  status: null,
  locationId: null,
  href: null,
  customerId: null,
  ...fields,
});

registerTagSubject("customer", async (id, executor) => {
  const [row] = await executor.select({ name: customers.name, phone: customers.phone }).from(customers).where(eq(customers._id, id)).limit(1);
  return row ? view("customer", id, { label: row.name, detail: row.phone ?? null, href: `/customers/${id}`, customerId: id }) : null;
});

registerTagSubject("membership", async (id, executor) => {
  const [row] = await executor
    .select({ planName: memberships.planName, status: memberships.status, endsOn: memberships.endsOn, customerId: memberships.customerId, locationId: memberships.locationId, customerName: customers.name })
    .from(memberships)
    .leftJoin(customers, eq(customers._id, memberships.customerId))
    .where(eq(memberships._id, id))
    .limit(1);
  if (!row) return null;
  return view("membership", id, {
    label: row.customerName ? `${row.customerName} · ${row.planName}` : row.planName,
    detail: `Until ${row.endsOn}`,
    status: row.status,
    locationId: row.locationId,
    href: `/customers/${row.customerId}`,
    customerId: row.customerId,
  });
});

registerTagSubject("job", async (id, executor) => {
  const [row] = await executor
    .select({ number: serviceJobs.number, label: serviceJobs.label, stage: serviceJobs.stage, customerId: serviceJobs.customerId, locationId: serviceJobs.locationId })
    .from(serviceJobs)
    .where(eq(serviceJobs._id, id))
    .limit(1);
  return row ? view("job", id, { label: `${row.number} · ${row.label}`, status: row.stage, locationId: row.locationId, href: `/jobs/${id}`, customerId: row.customerId }) : null;
});

registerTagSubject("job_line", async (id, executor) => {
  const [row] = await executor
    .select({ label: jobLines.label, jobId: jobLines.jobId, number: serviceJobs.number, stage: serviceJobs.stage, customerId: serviceJobs.customerId, locationId: serviceJobs.locationId })
    .from(jobLines)
    .innerJoin(serviceJobs, eq(serviceJobs._id, jobLines.jobId))
    .where(eq(jobLines._id, id))
    .limit(1);
  return row ? view("job_line", id, { label: row.label, detail: row.number, status: row.stage, locationId: row.locationId, href: `/jobs/${row.jobId}`, customerId: row.customerId }) : null;
});

registerTagSubject("resource", async (id, executor) => {
  const [row] = await executor.select({ name: resources.name, resourceType: resources.resourceType, locationId: resources.locationId }).from(resources).where(eq(resources._id, id)).limit(1);
  return row ? view("resource", id, { label: row.name, detail: row.resourceType, locationId: row.locationId, href: "/appointments/resources" }) : null;
});

registerTagSubject("fixed_asset", async (id, executor) => {
  const [row] = await executor.select({ number: fixedAssets.number, name: fixedAssets.name, status: fixedAssets.status, locationId: fixedAssets.locationId }).from(fixedAssets).where(eq(fixedAssets._id, id)).limit(1);
  return row ? view("fixed_asset", id, { label: row.name, detail: row.number, status: row.status, locationId: row.locationId ?? null, href: `/inventory/maintenance/${id}` }) : null;
});

registerTagSubject("product", async (id, executor) => {
  const [row] = await executor.select({ name: products.name, sku: products.sku }).from(products).where(eq(products._id, id)).limit(1);
  return row ? view("product", id, { label: row.name, detail: row.sku ?? null, href: `/products/${id}` }) : null;
});

registerTagSubject("staff", async (id, executor) => {
  const [row] = await executor.select({ name: staff.name }).from(staff).where(eq(staff.id, id)).limit(1);
  return row ? view("staff", id, { label: row.name }) : null;
});

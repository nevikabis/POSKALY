import { randomBytes } from "node:crypto";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  appointmentItems,
  appointments,
  customers,
  employees,
  resources,
  sales,
  staffServiceLevels,
  type AppointmentDepositStatus,
  type AppointmentItemRow,
  type AppointmentPolicyOutcome,
  type AppointmentRow,
  type AppointmentSource,
  type AppointmentStatus,
  type VisitKind,
} from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import { serialsOfAppointments, type AppointmentSerialView } from "@/lib/clinic/doctor-serial";
import { emitEvent, type EventType } from "@/lib/port-shims/events";
import { nextDocumentNumber } from "@/lib/numbering";
import { newId } from "@/lib/ids";

/**
 * CG3 W3-T3: how an appointment is read and the few writes every path shares: its number (A-1042), its manage-link
 * token, the guard rows (so two writes for one person or resource at one time cannot both pass the overlap check) and
 * its events.
 *
 * Guard rows: every transaction runs at REPEATABLE READ, whose snapshot is taken at its first statement; a lock taken
 * later does not refresh it. So a write first raises `guard_version` on every person and resource it touches (a real
 * UPDATE, in id order, people before resources). A second write for the same person waits on that row, then fails with
 * 40001 once the first commits, and `withTransaction` runs it again on a fresh snapshot that sees the first booking
 * (the same device `restaurant/bookings.ts` documents for tables).
 */

export const APPOINTMENT_NUMBER_KIND = "appointment";
export const APPOINTMENT_NUMBER_PREFIX = "A-";
export const APPOINTMENT_NUMBER_WIDTH = 4;

export interface AppointmentItemView {
  id: string;
  productId: string;
  name: string;
  employeeId: string | null;
  employeeName: string | null;
  resourceId: string | null;
  resourceName: string | null;
  levelId: string | null;
  startsAt: Date;
  endsAt: Date;
  durationMinutes: number;
  price: number;
  holdingId: string | null;
  /** BT T2 Clinic (D-755): how a doctor's consultation was priced (new, follow-up, report), and the visit it counts from. */
  visitKind: VisitKind | null;
  followUpOf: string | null;
}

export interface AppointmentDepositView {
  status: AppointmentDepositStatus;
  amount: number;
  requestId: string | null;
  receiptId: string | null;
  settledAt: Date | null;
}

/** P3B (D-670): the credit sale of an appointment's fee beyond its deposit: what it charged, what is still owed, whether it was voided. */
export interface AppointmentFeeChargeView {
  saleId: string;
  number: string;
  amount: number;
  due: number;
  voided: boolean;
}

export interface AppointmentView {
  id: string;
  number: string;
  locationId: string;
  customerId: string;
  customerName: string;
  customerPhone: string | null;
  customerEmail: string | null;
  status: AppointmentStatus;
  source: AppointmentSource;
  startsAt: Date;
  endsAt: Date;
  total: number;
  note: string | null;
  staffNote: string | null;
  recurrenceId: string | null;
  recurrenceIndex: number | null;
  deposit: AppointmentDepositView | null;
  holdExpiresAt: Date | null;
  checkedInAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  noShowAt: Date | null;
  cancelledAt: Date | null;
  cancelledByCustomer: boolean;
  cancelReason: string | null;
  policyOutcome: AppointmentPolicyOutcome | null;
  feeAmount: number | null;
  feeKept: number | null;
  /** P3B (D-670): what the fee asked beyond the deposit kept, put on the customer's account as a credit sale (null: none). */
  feeCharge: AppointmentFeeChargeView | null;
  saleId: string | null;
  items: AppointmentItemView[];
  /** BT T2 Clinic (D-755): the doctor's serial its check-in issued, and where it stands now (null: none). */
  serial: AppointmentSerialView | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export async function prepareAppointmentNumbers(): Promise<void> {
  // BT port: Posify's counter seeds itself on the first number (lib/numbering.ts).
}

/** The next number, taken in the write's own transaction (given back when it rolls back). */
export function takeAppointmentNumber(tx: Tx): Promise<string> {
  return nextDocumentNumber({ kind: APPOINTMENT_NUMBER_KIND, prefix: APPOINTMENT_NUMBER_PREFIX, width: APPOINTMENT_NUMBER_WIDTH, seedFrom: { column: appointments.number }, tx });
}

/** A new manage-link token: a letter and 24 characters of base64url (144 random bits); the appointment keeps it so reminders carry the same link. */
export function newManageToken(): string {
  return `a${randomBytes(18).toString("base64url")}`;
}

export const MANAGE_TOKEN_PATTERN = /^a[A-Za-z0-9_-]{24}$/;

/** Raises the guard rows of the people and resources a write touches (people first, each in id order). */
export async function guardTimes(tx: Tx, input: { employeeIds: ReadonlyArray<string | null | undefined>; resourceIds: ReadonlyArray<string | null | undefined> }): Promise<void> {
  const people = [...new Set(input.employeeIds.filter((id): id is string => typeof id === "string" && id !== ""))].sort();
  for (const employeeId of people) {
    await tx
      .insert(staffServiceLevels)
      .values({ _id: newId(), employeeId, isBookable: false, bookableOnline: true, guardVersion: 1 })
      .onConflictDoUpdate({ target: [staffServiceLevels.employeeId], set: { guardVersion: sql`${staffServiceLevels.guardVersion} + 1` } });
  }
  const things = [...new Set(input.resourceIds.filter((id): id is string => typeof id === "string" && id !== ""))].sort();
  for (const id of things) {
    await tx.update(resources).set({ guardVersion: sql`${resources.guardVersion} + 1` }).where(eq(resources._id, id));
  }
}

function itemViewOf(row: AppointmentItemRow, employees: ReadonlyMap<string, string>, resourceNames: ReadonlyMap<string, string>): AppointmentItemView {
  return {
    id: row._id,
    productId: row.productId,
    name: row.name,
    employeeId: row.employeeId ?? null,
    employeeName: row.employeeId ? (employees.get(row.employeeId) ?? null) : null,
    resourceId: row.resourceId ?? null,
    resourceName: row.resourceId ? (resourceNames.get(row.resourceId) ?? null) : null,
    levelId: row.levelId ?? null,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    durationMinutes: Math.round((row.endsAt.getTime() - row.startsAt.getTime()) / 60_000),
    price: row.price,
    holdingId: row.holdingId ?? null,
    visitKind: row.visitKind ?? null,
    followUpOf: row.followUpOf ?? null,
  };
}

function viewOf(
  row: AppointmentRow,
  customer: { name: string; phone: string | null; email: string | null },
  items: AppointmentItemView[],
  feeCharge: AppointmentFeeChargeView | null = null,
  serial: AppointmentSerialView | null = null,
): AppointmentView {
  return {
    id: row._id,
    number: row.number,
    locationId: row.locationId,
    customerId: row.customerId,
    customerName: customer.name,
    customerPhone: customer.phone,
    customerEmail: customer.email,
    status: row.status,
    source: row.source,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    total: row.total,
    note: row.note ?? null,
    staffNote: row.staffNote ?? null,
    recurrenceId: row.recurrenceId ?? null,
    recurrenceIndex: row.recurrenceIndex ?? null,
    deposit: row.depositStatus && row.depositAmount !== null ? { status: row.depositStatus, amount: row.depositAmount, requestId: row.depositRequestId ?? null, receiptId: row.depositReceiptId ?? null, settledAt: row.depositSettledAt ?? null } : null,
    holdExpiresAt: row.holdExpiresAt ?? null,
    checkedInAt: row.checkedInAt ?? null,
    startedAt: row.startedAt ?? null,
    completedAt: row.completedAt ?? null,
    noShowAt: row.noShowAt ?? null,
    cancelledAt: row.cancelledAt ?? null,
    cancelledByCustomer: row.cancelledByCustomer,
    cancelReason: row.cancelReason ?? null,
    policyOutcome: row.policyOutcome ?? null,
    feeAmount: row.feeAmount ?? null,
    feeKept: row.feeKept ?? null,
    feeCharge,
    saleId: row.saleId ?? null,
    items,
    serial,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Appointments by id, with their customer and items (rows the scope cannot see are none: RLS decides the tenant, the caller the branch). */
export async function readAppointments(ids: readonly string[], executor: Executor = getDb()): Promise<AppointmentView[]> {
  if (ids.length === 0) return [];
  const rows = await executor.select().from(appointments).where(inArray(appointments._id, [...ids]));
  if (rows.length === 0) return [];
  const [people, itemRows] = await Promise.all([
    executor.select({ id: customers._id, name: customers.name, phone: customers.phone, email: customers.email }).from(customers).where(inArray(customers._id, [...new Set(rows.map((r) => r.customerId))])),
    executor.select().from(appointmentItems).where(inArray(appointmentItems.appointmentId, rows.map((r) => r._id))).orderBy(asc(appointmentItems.position)),
  ]);
  const employeeIds = [...new Set(itemRows.flatMap((i) => (i.employeeId ? [i.employeeId] : [])))];
  const resourceIds = [...new Set(itemRows.flatMap((i) => (i.resourceId ? [i.resourceId] : [])))];
  const feeSaleIds = [...new Set(rows.flatMap((r) => (r.feeSaleId ? [r.feeSaleId] : [])))];
  const [employeeRows, resourceRows, feeSales, serials] = await Promise.all([
    employeeIds.length ? executor.select({ id: employees._id, name: employees.name }).from(employees).where(inArray(employees._id, employeeIds)) : Promise.resolve([]),
    resourceIds.length ? executor.select({ id: resources._id, name: resources.name }).from(resources).where(inArray(resources._id, resourceIds)) : Promise.resolve([]),
    feeSaleIds.length ? executor.select({ id: sales._id, number: sales.number, total: sales.total, due: sales.due, status: sales.status }).from(sales).where(inArray(sales._id, feeSaleIds)) : Promise.resolve([]),
    // BT T2 Clinic (D-755): the serial a check-in issued (only appointments checked in can have one).
    serialsOfAppointments(
      rows.filter((r) => r.checkedInAt !== null).map((r) => r._id),
      executor,
    ),
  ]);
  const feeChargeOf = new Map(feeSales.map((sale) => [sale.id, { saleId: sale.id, number: sale.number, amount: sale.total, due: sale.status === "voided" ? 0 : sale.due, voided: sale.status === "voided" }]));
  const employeeNames = new Map(employeeRows.map((e) => [e.id, e.name]));
  const resourceNames = new Map(resourceRows.map((r) => [r.id, r.name]));
  const customerById = new Map(people.map((p) => [p.id, { name: p.name, phone: p.phone ?? null, email: p.email ?? null }]));
  const order = new Map(ids.map((id, index) => [id, index]));
  return rows
    .map((row) =>
      viewOf(
        row,
        customerById.get(row.customerId) ?? { name: "", phone: null, email: null },
        itemRows.filter((i) => i.appointmentId === row._id).map((i) => itemViewOf(i, employeeNames, resourceNames)),
        row.feeSaleId ? (feeChargeOf.get(row.feeSaleId) ?? null) : null,
        serials.get(row._id) ?? null,
      ),
    )
    .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

export async function readAppointment(id: string, executor: Executor = getDb()): Promise<AppointmentView | null> {
  return (await readAppointments([id], executor))[0] ?? null;
}

/** Locks one appointment's row inside a transaction and answers it (null when there is none). */
export async function lockAppointment(tx: Tx, id: string): Promise<AppointmentRow | null> {
  const [row] = await tx.select().from(appointments).where(eq(appointments._id, id)).for("update").limit(1);
  return row ?? null;
}

/** Writes an appointment event on the `dashboard` channel (webhooks and automations, never streamed to a person), in the writer's transaction. */
export async function emitAppointmentEvent(
  tx: Executor,
  type: "appointment.created" | "appointment.updated" | "appointment.cancelled",
  appointment: Pick<AppointmentRow, "_id" | "number" | "locationId" | "status" | "startsAt" | "customerId">,
  now: Date,
): Promise<void> {
  await emitEvent(tx, {
    channel: "dashboard",
    type,
    id: appointment._id,
    data: { number: appointment.number, locationId: appointment.locationId, customerId: appointment.customerId, status: appointment.status, startsAt: appointment.startsAt.toISOString() },
    occurredAt: now,
  });
}

/** Whether a unique violation hit the named index. */
export function violatesIndex(error: unknown, name: string): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current && typeof current === "object"; depth += 1) {
    const { code, constraint } = current as { code?: unknown; constraint?: unknown };
    if (code === "23505" && constraint === name) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}


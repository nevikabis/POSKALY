import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { employees, users as staff } from "@/lib/pg/schema";
import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { createSystemAuditContext, type AuditContext } from "@/lib/audit";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";
import { featureRefusal } from "@/lib/port-shims/entitlements";
import { isValidId } from "@/lib/ids";

/**
 * CG3 W3-T3 (G8.1 to G8.3; design/SV.md § Shared "Gates"): who may do what with appointments, and the plan feature that
 * carries them.
 *
 *   appointments.view      the calendar, the list, one appointment
 *   appointments.book      make, move, cancel, check in, start and complete an appointment (a person without
 *                          `appointments.manage` works their own column: the services below only say who is acting;
 *                          the calendar's own-column filter is the list's `employeeId` the API sets for them)
 *   appointments.manage    other people's columns, no-show, requests, the waiting list, the reports
 *   appointments.settings  resources, staff and skills, policies and reminders, the booking page, a service's booking fields
 *
 * CLN-A (D-941): a clinic's nurse, doctor and lab see every appointment of their branches, read only
 * (APPOINTMENT_READ_ALL_KEYS): the nurse opens any patient's visit to take vitals, the lab sees who is in today. Acting
 * (check in, start, complete, move, cancel, notes) stays their own column unless they hold `appointments.manage`.
 *
 * The plan feature `appointments.booking` (module `appointments`; REGISTRY: the plain key `appointments`, W2-J maps it to
 * this form) gates every route and every service that makes or changes one. The public booking page and the customer
 * links are gated by it too: a shop whose plan leaves it out has no page.
 */

export const APPOINTMENTS_FEATURE = "appointments.booking";
export const APPOINTMENTS_MODULE = "appointments";

export const APPOINTMENT_KEYS = {
  view: "appointments.view",
  book: "appointments.book",
  manage: "appointments.manage",
  settings: "appointments.settings",
} as const;
export type AppointmentKey = (typeof APPOINTMENT_KEYS)[keyof typeof APPOINTMENT_KEYS];

/** Someone acting on appointments: a member of staff, or the system (the public page, the sweep, the PayMate webhook). */
export interface AppointmentActor {
  /** A staff member's id; null for the system and a customer on the public page. */
  userId: string | null;
  name: string;
  permissions: readonly string[];
  scope: LocationScope;
  audit: AuditContext;
  /** The system acts for a customer (`public`) or for nobody (`system`); a member of staff is `member`. */
  kind: "member" | "customer" | "system";
}

/** The actor of what nobody clicked: the sweep, the PayMate notice. */
export function systemAppointmentActor(name = "Appointments"): AppointmentActor {
  return { userId: null, name, permissions: Object.values(APPOINTMENT_KEYS), scope: { locationIds: null, registerIds: null }, audit: createSystemAuditContext(), kind: "system" };
}

/** The actor of a customer on the booking page or their own link: the same rights as the system, for their own appointment only (the service checks the token). */
export function customerAppointmentActor(name: string): AppointmentActor {
  return { ...systemAppointmentActor(name), kind: "customer" };
}

export function requireAppointmentKey(actor: Pick<AppointmentActor, "permissions">, key: AppointmentKey, words: string): void {
  if (!hasPermission(actor.permissions, key)) {
    const refusal = new AuthorizationError(words);
    refusal.details = { permissions: [key] };
    throw refusal;
  }
}

export function mayManageAppointments(actor: Pick<AppointmentActor, "permissions">): boolean {
  return hasPermission(actor.permissions, APPOINTMENT_KEYS.manage);
}

/**
 * CLN-A (D-941): the keys that see every appointment of the person's branches, not only their own column: managing them,
 * or a clinic's record keys (clinic/clinic-access.ts names them; spelled here, since that file builds on this one).
 */
export const APPOINTMENT_READ_ALL_KEYS: readonly string[] = [APPOINTMENT_KEYS.manage, "clinic.view_records", "clinic.record_vitals", "clinic.lab_results"];

/** Whether the person sees every appointment of their branches (read only without `appointments.manage`). */
export function maySeeAllAppointments(actor: Pick<AppointmentActor, "permissions">): boolean {
  return hasPermission(actor.permissions, APPOINTMENT_READ_ALL_KEYS);
}

/** Refuses what the plan leaves out: 403 MODULE_DISABLED, as the API's gate answers. */
export async function assertAppointmentsOnPlan(): Promise<void> {
  if (!(await tenantHasFeature(APPOINTMENTS_FEATURE))) throw featureRefusal(APPOINTMENTS_FEATURE, APPOINTMENTS_MODULE);
}

/** A branch the person may work at, else 404 (another branch's records are not named). */
export function assertAppointmentBranch(actor: Pick<AppointmentActor, "scope">, locationId: string): void {
  if (!canAccessLocation(actor.scope, locationId)) throw new NotFoundError("Branch");
}

export function assertId(value: unknown, field: string): string {
  const id = String(value ?? "").trim().toLowerCase();
  if (!isValidId(id)) throw new ValidationError({ [field]: ["Not a record id"] });
  return id;
}

/** The employee record of a staff login (the person's own column on the calendar), or null. */
export async function employeeOfUser(userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const [row] = await getDb().select({ id: employees._id }).from(employees).where(and(eq(employees.userId, userId), eq(employees.status, "active"))).limit(1);
  return row?.id ?? null;
}

/** Names of employees by id (for views). */
export async function employeeNames(ids: readonly string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return new Map();
  const rows = await getDb().select({ id: employees._id, name: employees.name }).from(employees).where(inArray(employees._id, unique));
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** Whether a login is a real staff member (for `created_by`): a customer or the system leaves it null. */
export async function staffIdOrNull(userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const [row] = await getDb().select({ id: staff.id }).from(staff).where(eq(staff.id, userId)).limit(1);
  return row?.id ?? null;
}

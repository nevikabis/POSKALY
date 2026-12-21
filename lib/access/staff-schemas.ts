import * as z from "zod";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";
import { MAX_ALLOWED_PASSWORD_LENGTH, MIN_ALLOWED_PASSWORD_LENGTH } from "@/lib/auth/password-rules";
import { ROLE_HOME_PAGES } from "@/lib/access/home-page";
import { ROLE_DASHBOARD_FOCUSES } from "@/lib/dashboard/widgets";
import { MEMBER_STATUSES } from "@/lib/access/staff-member-status";

/** The request bodies and queries of the staff, role and profile routes. */

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const salesTarget = z.number().positive("A target must be above zero").max(1_000_000_000_000, "That target is too large").nullable();
const ids = (max: number) => z.array(recordId).max(max).transform((list) => [...new Set(list.map((id) => id.toLowerCase()))]);

export const StaffCreateSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(100),
    email: z.string().trim().toLowerCase().email("Enter a valid email address").max(254),
    roleId: recordId,
    /** Roles review 20: roles carried beside the main one (at most five; the service says so). */
    extraRoleIds: ids(20).optional(),
    jobTitle: z.string().trim().max(80).optional(),
    /** N1: the number text notifications go to. */
    phone: z.string().trim().max(40).nullable().optional(),
    locationIds: ids(100).optional(),
    registerIds: ids(500).optional(),
    /** "password": the creator types a first password; "invite": an email asks the person to set one. */
    access: z.enum(["password", "invite"]),
    password: z.string().min(MIN_ALLOWED_PASSWORD_LENGTH).max(MAX_ALLOWED_PASSWORD_LENGTH).optional(),
    /** The language the invitation opens in. */
    locale: z.string().max(10).optional(),
    /** HRM §4.2 "Give a login": the HR file the new login joins. */
    employeeId: recordId.optional(),
    /** Roles review 14: when their access ends, on the business's clock (temporary access). */
    accessEnds: z
      .object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"),
        time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 18:00"),
      })
      .nullable()
      .optional(),
  })
  .refine((value) => value.access === "invite" || Boolean(value.password), {
    message: "Type a first password, or send an invitation instead",
    path: ["password"],
  });

export const StaffUpdateSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(100),
    jobTitle: z.string().trim().max(80),
    phone: z.string().trim().max(40).nullable(),
    /** G12: percent of net sales; null clears it. */
    commissionRate: z.number().min(0, "Commission cannot be negative").max(100, "Commission cannot exceed 100%").nullable(),
    /** Cashier dashboard audit R5: net sales to ring up a day, a week and a month; null clears one. */
    salesTargets: z.object({ daily: salesTarget, weekly: salesTarget, monthly: salesTarget }).partial(),
    roleId: recordId,
    /** Roles review 20: the whole list of extra roles; [] takes them all off. */
    extraRoleIds: ids(20),
    status: z.enum([USER_ACCOUNT_STATUS.ACTIVE, USER_ACCOUNT_STATUS.SUSPENDED]),
    locationIds: ids(100),
    registerIds: ids(500),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: "Nothing to change" });

export const StaffListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  status: z.enum(MEMBER_STATUSES).optional(),
  roleId: recordId.optional(),
  locationId: recordId.optional(),
});

export const StaffNoteSchema = z.object({ body: z.string().trim().min(1, "A note cannot be empty").max(2000) });

export const StaffInviteQuerySchema = z.object({ locale: z.string().max(10).optional() });

export const PinSchema = z.object({ pin: z.string().min(1).max(16) });

/** A new password for a colleague; the policy itself is checked on the server. Never trimmed. */
export const StaffPasswordSchema = z.object({
  password: z.string().min(MIN_ALLOWED_PASSWORD_LENGTH).max(MAX_ALLOWED_PASSWORD_LENGTH),
  resetTwoFactor: z.boolean().optional(),
});

export const RoleCreateSchema = z.object({
  name: z.string().trim().min(1, "Role name is required").max(80),
  description: z.string().trim().max(500).optional(),
  permissions: z.array(z.string().max(80)).max(500).optional(),
  copyFromId: recordId.optional(),
});

export const RoleUpdateSchema = z
  .object({
    name: z.string().trim().min(1, "Role name is required").max(80),
    description: z.string().trim().max(500),
    permissions: z.array(z.string().max(80)).max(500),
    /** Cashier dashboard audit G10: where its holders land after signing in. */
    homePage: z.enum(ROLE_HOME_PAGES),
    /** Role dashboards R1: the job its dashboard is laid out for, or "auto". */
    dashboardFocus: z.enum(ROLE_DASHBOARD_FOCUSES),
    /** The role's `updatedAt` as the editor loaded it: a save over someone else's is refused (G2). */
    expectedUpdatedAt: z.iso.datetime().nullable(),
  })
  .partial()
  .refine((value) => Object.keys(value).some((key) => key !== "expectedUpdatedAt"), { message: "Nothing to change" });

export const ProfileSchema = z.object({ name: z.string().trim().min(1, "Name is required").max(100) });

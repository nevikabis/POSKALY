import * as z from "zod";
import { EMPLOYEE_NOTE_KINDS, EMPLOYEE_STATUSES, EMPLOYMENT_TYPES, PAY_FREQUENCIES, UPLOADED_DOCUMENT_KINDS } from "@/lib/hr/hr-values";

/**
 * What the employee file's routes accept (docs/HRM_PLAN.md §6.3 W1-A). The
 * service checks the rest: who may write which tier, the branches in the
 * caller's scope, a manager without a circle, a code nobody else has.
 */

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id").transform((id) => id.toLowerCase());
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date");
/** A blank box is "none": stored as null. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((value) => (value === undefined ? undefined : value || null));
const optionalDay = day.nullable().optional().or(z.literal("").transform(() => null));

/** The work tier of a file (`hr.manage_employees`). */
const workFields = {
  code: z.string().trim().min(1, "Give a number").max(40),
  name: z.string().trim().min(1, "Name is required").max(100),
  legalGivenName: optionalText(100),
  legalFamilyName: optionalText(100),
  phone: optionalText(40),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .refine((value) => value === "" || /^\S+@\S+\.\S+$/.test(value), "Enter a valid email address")
    .nullable()
    .optional()
    .transform((value) => (value === undefined ? undefined : value || null)),
  jobTitle: optionalText(80),
  departmentId: recordId.nullable(),
  managerId: recordId.nullable(),
  homeLocationId: recordId,
  otherLocationIds: z.array(recordId).max(100),
  employmentType: z.enum(EMPLOYMENT_TYPES),
  hireDate: day,
  payFrequency: z.enum(PAY_FREQUENCIES),
  workDays: z.array(z.number().int().min(0).max(6)).max(7),
  overtimeEligible: z.boolean(),
  emergencyName: optionalText(100),
  emergencyPhone: optionalText(40),
  emergencyRelation: optionalText(60),
};

/** The private tier (`hr.manage_employees` and `hr.view_private`). */
const privateFields = {
  dateOfBirth: optionalDay,
  address: optionalText(500),
  nationalId: optionalText(60),
};

/** A new employee without a login (§4.2): a name, a home branch and a start date; the rest is optional. */
export const EmployeeCreateSchema = z.object({
  ...workFields,
  code: workFields.code.optional(),
  departmentId: workFields.departmentId.optional(),
  managerId: workFields.managerId.optional(),
  otherLocationIds: workFields.otherLocationIds.optional(),
  employmentType: workFields.employmentType.optional(),
  payFrequency: workFields.payFrequency.optional(),
  workDays: workFields.workDays.optional(),
  overtimeEligible: workFields.overtimeEligible.optional(),
  ...privateFields,
});
/** What the service takes: the schema's output, only the name, home branch and start date required. */
export type EmployeeCreateInput = Pick<z.output<typeof EmployeeCreateSchema>, "name" | "homeLocationId" | "hireDate"> &
  Partial<z.output<typeof EmployeeCreateSchema>>;

/** Only what changes; `version` refuses a save over someone else's (409). */
export const EmployeeUpdateSchema = z
  .object({ ...workFields, ...privateFields, version: z.number().int().min(0) })
  .partial()
  .refine((input) => Object.keys(input).some((key) => key !== "version"), "Nothing to change");
export type EmployeeUpdateInput = z.infer<typeof EmployeeUpdateSchema>;

export const LOGIN_FILTERS = ["with", "without"] as const;
export const EMPLOYEE_SORTS = ["name", "code", "hireDate"] as const;

export const EmployeeListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  status: z.enum(EMPLOYEE_STATUSES).or(z.literal("all")).optional(),
  employmentType: z.enum(EMPLOYMENT_TYPES).or(z.literal("all")).optional(),
  locationId: recordId.or(z.literal("all")).optional(),
  departmentId: recordId.or(z.enum(["all", "none"])).optional(),
  login: z.enum(LOGIN_FILTERS).or(z.literal("all")).optional(),
  /** The hire date filter: a period's id or `YYYY-MM-DD_YYYY-MM-DD` (lib/dates/date-filter.ts). */
  hired: z.string().max(40).optional(),
  sortBy: z.enum(EMPLOYEE_SORTS).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
});
export type EmployeeListQuery = z.infer<typeof EmployeeListQuerySchema>;

export const DepartmentCreateSchema = z.object({ name: z.string().trim().min(1, "Name is required").max(80) });
export const DepartmentUpdateSchema = z
  .object({ name: z.string().trim().min(1, "Name is required").max(80), position: z.number().int().min(0).max(10_000), isActive: z.boolean() })
  .partial()
  .refine((input) => Object.keys(input).length > 0, "Nothing to change");

export const EmployeeNoteCreateSchema = z
  .object({
    kind: z.enum(EMPLOYEE_NOTE_KINDS).default("note"),
    rating: z.number().int().min(1).max(5).nullable().optional(),
    body: z.string().trim().min(1, "A note cannot be empty").max(2000),
  })
  .refine((input) => input.kind !== "review" || typeof input.rating === "number", { message: "Give the review a score from 1 to 5", path: ["rating"] })
  .refine((input) => input.kind === "review" || input.rating === undefined || input.rating === null, {
    message: "Only a review has a score",
    path: ["rating"],
  });

export const NotesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** The fields sent beside a document's file, and what may be changed later. */
export const EmployeeDocumentMetaSchema = z.object({
  kind: z.enum(UPLOADED_DOCUMENT_KINDS),
  title: z.string().trim().min(1, "Give the document a title").max(120),
  expiresOn: optionalDay,
});
export const EmployeeDocumentUpdateSchema = EmployeeDocumentMetaSchema.partial().refine((input) => Object.keys(input).length > 0, "Nothing to change");

export const LinkLoginSchema = z.object({ userId: z.string().trim().min(1).max(64) });

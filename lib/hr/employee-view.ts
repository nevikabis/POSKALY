import type { EmployeeStatus, EmploymentType, PayFrequency, WeekDay } from "@/lib/hr/hr-values";

/**
 * What a viewer may see of an HR file (docs/HRM_PLAN.md P4, §4.13): three
 * tiers, decided here and only here. The list, the file, the CSV, the reports
 * and every HR API pass the stored file through `employeeView`, which leaves
 * out every key of a tier the viewer does not hold: a manager with `hr.view`
 * alone gets a response with no `nationalId` or `bankAccountNumber` key at
 * all, not one set to null.
 *
 * - work (`hr.view`): who they are and where they work, their phone and the
 *   emergency contact;
 * - private (`hr.view_private`): date of birth, address, national ID (and the
 *   documents, warnings and reviews, kept elsewhere);
 * - pay (`hr.view_pay`): bank details and tax ID (rates and pay runs too).
 *
 * Client-safe: the screens import the types and the field lists.
 */

/** The work tier's fields. */
export const WORK_FIELDS = [
  "code",
  "name",
  "legalGivenName",
  "legalFamilyName",
  "phone",
  "email",
  "jobTitle",
  "departmentId",
  "managerId",
  "homeLocationId",
  "otherLocationIds",
  "employmentType",
  "status",
  "hireDate",
  "endDate",
  "endReason",
  "endNote",
  "payFrequency",
  "workDays",
  "overtimeEligible",
  "emergencyName",
  "emergencyPhone",
  "emergencyRelation",
] as const;

/** The private tier's fields (`hr.view_private`). */
export const PRIVATE_FIELDS = ["dateOfBirth", "address", "nationalId"] as const;

/** The pay tier's fields (`hr.view_pay`). */
export const PAY_FIELDS = ["bankAccountName", "bankName", "bankAccountNumber", "bankRouting", "taxId"] as const;

export type PrivateField = (typeof PRIVATE_FIELDS)[number];
export type PayField = (typeof PAY_FIELDS)[number];

/** An HR file as the services read it, every tier included. Never sent as it is. */
export interface EmployeeRecord {
  id: string;
  code: string;
  userId: string | null;
  name: string;
  legalGivenName: string | null;
  legalFamilyName: string | null;
  phone: string | null;
  email: string | null;
  jobTitle: string | null;
  departmentId: string | null;
  managerId: string | null;
  homeLocationId: string;
  otherLocationIds: string[];
  employmentType: EmploymentType;
  status: EmployeeStatus;
  hireDate: string;
  endDate: string | null;
  endReason: string | null;
  endNote: string | null;
  payFrequency: PayFrequency;
  workDays: WeekDay[];
  overtimeEligible: boolean;
  emergencyName: string | null;
  emergencyPhone: string | null;
  emergencyRelation: string | null;
  dateOfBirth: string | null;
  address: string | null;
  nationalId: string | null;
  bankAccountName: string | null;
  bankName: string | null;
  bankAccountNumber: string | null;
  bankRouting: string | null;
  taxId: string | null;
  erasedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  /** Names the file shows beside the ids (read with it). */
  departmentName: string | null;
  manager: { id: string; code: string; name: string } | null;
  /** The login, when there is one: enough to link to it on the Team page. */
  login: { id: string; email: string; status: string; isOwner: boolean } | null;
  /** A clock PIN is set: the login's register PIN, or the file's own for someone without a login (P9). */
  hasPin: boolean;
}

/** What every viewer with `hr.view` gets. */
export type EmployeeWorkView = Omit<EmployeeRecord, PrivateField | PayField>;

/** What `employeeView` hands out: the work tier, plus the tiers the viewer holds. */
export type EmployeeView = EmployeeWorkView & Partial<Pick<EmployeeRecord, PrivateField | PayField>>;

/** Who is looking: their resolved permission keys (every key for the Owner). */
export interface EmployeeViewer {
  permissions: readonly string[];
}

/** The tiers a viewer holds, beyond the work tier everyone with `hr.view` has. */
export function viewerTiers(viewer: EmployeeViewer): { private: boolean; pay: boolean } {
  return { private: viewer.permissions.includes("hr.view_private"), pay: viewer.permissions.includes("hr.view_pay") };
}

/** The file as the viewer may see it: the tiers they do not hold are not in the object at all. */
export function employeeView(employee: EmployeeRecord, viewer: EmployeeViewer): EmployeeView {
  const tiers = viewerTiers(viewer);
  const view: Record<string, unknown> = { ...employee };
  if (!tiers.private) for (const field of PRIVATE_FIELDS) delete view[field];
  if (!tiers.pay) for (const field of PAY_FIELDS) delete view[field];
  return view as EmployeeView;
}

/** One row of HR → Employees: the work tier only, whoever looks (the list never carries private or pay data). */
export interface EmployeeListRow {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  jobTitle: string | null;
  departmentId: string | null;
  departmentName: string | null;
  homeLocationId: string;
  homeLocationName: string;
  employmentType: EmploymentType;
  status: EmployeeStatus;
  hireDate: string;
  hasLogin: boolean;
}

/** Whether a note of this kind is the private tier's (P8): warnings and reviews. */
export function isPrivateNoteKind(kind: string): boolean {
  return kind === "warning" || kind === "review";
}

/**
 * An identifier as the activity log keeps it (P34): the last four characters
 * behind `••••`, never the whole number; nothing for nothing.
 */
export function maskIdentifier(value: string | null | undefined): string | null {
  const text = (value ?? "").replace(/\s+/g, "");
  if (!text) return null;
  return `••••${text.slice(-4)}`;
}

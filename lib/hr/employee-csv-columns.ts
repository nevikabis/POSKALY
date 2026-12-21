import { EMPLOYMENT_TYPES, PAY_FREQUENCIES, type EmploymentType, type PayFrequency } from "@/lib/hr/hr-values";

/**
 * The columns of the employees CSV (docs/HRM_PLAN.md P39), one list for the
 * import and the export: a file exported here imports back as it is.
 * Client-safe: the import dialog builds its sample file from it.
 *
 * The private columns are read and written only with `hr.view_private`, the
 * pay columns only with `hr.view_pay`; the export leaves out the ones its
 * reader may not see.
 */

export type EmployeeCsvTier = "work" | "private" | "pay";

export interface EmployeeCsvColumn {
  key: string;
  header: string;
  tier: EmployeeCsvTier;
}

export const EMPLOYEE_CSV_COLUMNS: readonly EmployeeCsvColumn[] = [
  { key: "code", header: "Number", tier: "work" },
  { key: "name", header: "Name", tier: "work" },
  { key: "legalGivenName", header: "Legal given name", tier: "work" },
  { key: "legalFamilyName", header: "Legal family name", tier: "work" },
  { key: "phone", header: "Phone", tier: "work" },
  { key: "email", header: "Email", tier: "work" },
  { key: "jobTitle", header: "Job title", tier: "work" },
  { key: "department", header: "Department", tier: "work" },
  { key: "homeBranch", header: "Home branch code", tier: "work" },
  { key: "employmentType", header: "Employment type", tier: "work" },
  { key: "hireDate", header: "Hire date", tier: "work" },
  { key: "payFrequency", header: "Pay frequency", tier: "work" },
  { key: "dateOfBirth", header: "Date of birth", tier: "private" },
  { key: "address", header: "Address", tier: "private" },
  { key: "nationalId", header: "National ID", tier: "private" },
  { key: "bankAccountName", header: "Bank account name", tier: "pay" },
  { key: "bankName", header: "Bank", tier: "pay" },
  { key: "bankAccountNumber", header: "Bank account number", tier: "pay" },
  { key: "bankRouting", header: "Bank routing or IBAN", tier: "pay" },
  { key: "taxId", header: "Tax ID", tier: "pay" },
];

/** The columns a person may read or write, by the tiers they hold. */
export function employeeCsvColumns(tiers: { private: boolean; pay: boolean }): EmployeeCsvColumn[] {
  return EMPLOYEE_CSV_COLUMNS.filter((column) => column.tier === "work" || (column.tier === "private" ? tiers.private : tiers.pay));
}

/** A header as typed in a spreadsheet, matched to its column ignoring case, spaces and punctuation. */
export function employeeCsvColumnOf(header: string): EmployeeCsvColumn | undefined {
  const plain = header.toLowerCase().replace(/[^a-z]/g, "");
  return EMPLOYEE_CSV_COLUMNS.find((column) => column.header.toLowerCase().replace(/[^a-z]/g, "") === plain || column.key.toLowerCase() === plain);
}

/** "Full time", "full_time", "FULL-TIME" → `full_time`; anything else null. */
export function employmentTypeOf(value: string): EmploymentType | null {
  const plain = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return (EMPLOYMENT_TYPES as readonly string[]).includes(plain) ? (plain as EmploymentType) : null;
}

export function payFrequencyOf(value: string): PayFrequency | null {
  const plain = value.trim().toLowerCase().replace(/[\s-]+/g, "");
  if (plain === "fortnightly" || plain === "biweekly") return "biweekly";
  return (PAY_FREQUENCIES as readonly string[]).includes(plain) ? (plain as PayFrequency) : null;
}

/** The import's limits: a file of a few hundred people, sent in chunks. */
export const EMPLOYEE_IMPORT_MAX_ROWS = 2000;
export const EMPLOYEE_IMPORT_CHUNK_ROWS = 200;
export const EMPLOYEE_IMPORT_MAX_FILE_BYTES = 2 * 1024 * 1024;

/** Two example rows for the sample file. */
export function employeeImportSampleRows(): string[][] {
  return [
    ["", "Jamal Uddin", "Jamal", "Uddin", "+8801711000011", "", "Cleaner", "Store", "MAIN", "part_time", "2026-07-01", "weekly"],
    ["EMP-000120", "Salma Akter", "", "", "+8801711000012", "salma@example.com", "Cashier", "Front", "MAIN", "full_time", "2026-06-15", "monthly"],
  ];
}

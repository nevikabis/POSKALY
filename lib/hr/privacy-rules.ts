/**
 * The rules of erasing someone's private data (docs/HRM_PLAN.md P34, §4.13).
 * Pure and client-safe: the job, "Erase now" and the screens agree on them.
 *
 * Erased: the date of birth, address, national ID, emergency contact, bank
 * details and tax ID on the file; their documents (the files too) but the
 * letters; their private notes (warnings and reviews, P8); the documents on
 * their leave requests; the bank details pay run lines kept at approval.
 * HRM2 (docs/HRM2_PLAN.md §4.22) adds: their tax declarations (and the papers
 * with them), the words of their appraisals (the scores stay), the
 * certificates of their trainings (the record of the training stays), and,
 * when they were hired through recruitment, what the candidate record held
 * (phone, email, source, rating, CV, the words of every note and interview).
 *
 * Kept: the name, number, job and branches, the hours, the leave and the pay
 * history with every amount (income tax, provident fund and gratuity lines
 * and ledgers included), because the books and the law need them; the
 * letters the business issued, which are its own record; their expense
 * claims with the receipts, which back an expense in the books.
 */

/** The file's fields an erasure empties. */
export const ERASED_EMPLOYEE_FIELDS = [
  "dateOfBirth",
  "address",
  "nationalId",
  "emergencyName",
  "emergencyPhone",
  "emergencyRelation",
  "bankAccountName",
  "bankName",
  "bankAccountNumber",
  "bankRouting",
  "taxId",
] as const;
export type ErasedEmployeeField = (typeof ERASED_EMPLOYEE_FIELDS)[number];

/** The document kinds an erasure keeps: a letter is the business's own record of what it told them (§4.22). */
export const KEPT_DOCUMENT_KINDS = ["letter"] as const;

/** The appraisal fields an erasure empties: their words; the scores stay (§4.22). */
export const ERASED_APPRAISAL_FIELDS = ["selfComment", "comment"] as const;

/** The note kinds only `hr.view_private` sees (P8): an erasure deletes them. */
export const PRIVATE_NOTE_KINDS = ["warning", "review"] as const;

/** The day the private data of someone whose employment ended on `endDate` is due to go, `years` later (29 Feb → 28 Feb). */
export function eraseDueOn(endDate: string, years: number): string {
  const [y, m, d] = endDate.split("-").map(Number);
  const year = y! + years;
  const lastDay = new Date(Date.UTC(year, m!, 0)).getUTCDate();
  return `${year}-${String(m).padStart(2, "0")}-${String(Math.min(d!, lastDay)).padStart(2, "0")}`;
}

/** Whether a file's private data is due to be erased on `today` under Settings → HR "Erase private data after". */
export function isEraseDue(employee: { status: string; endDate: string | null; erasedAt: Date | string | null }, years: number | null, today: string): boolean {
  if (years === null || employee.erasedAt || employee.status !== "ended" || !employee.endDate) return false;
  return eraseDueOn(employee.endDate, years) <= today;
}

/** Whether a typed name confirms "Erase now": the file's name, ignoring case and spaces around it. */
export function confirmsName(typed: string, name: string): boolean {
  const clean = (value: string) => value.trim().replace(/\s+/g, " ").toLocaleLowerCase();
  return clean(typed) !== "" && clean(typed) === clean(name);
}

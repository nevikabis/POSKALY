import "server-only";

import { ConflictError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { buildCsv } from "@/lib/exports/csv";
import { safeFilename } from "@/lib/exports/report-document";
import type { PayRunRecord } from "@/lib/hr/pay-run-records";

/**
 * The files a pay run leaves the building as (docs/HRM_PLAN.md P30, D2):
 *
 * - **Bank file**: one row per person paid by bank transfer, from the bank
 *   details kept when the run was approved (`pay_run_lines.bank`), so a file
 *   made later still pays the account that was approved. Almost every bank
 *   takes a CSV; each country's own format (SEPA, NACHA, BACS…) comes later.
 * - **Pay run file**: every payslip line, one row each, for the accountant or
 *   a country's payroll app to work from.
 *
 * The columns are English and fixed, so a spreadsheet or another program
 * reads them the same way every month. Making either file is in the activity
 * log (never with its numbers).
 */

const POSTED = ["approved", "part_paid", "paid"];

export const BANK_FILE_COLUMNS = ["Employee number", "Name", "Account name", "Bank", "Account number", "Routing / IBAN", "Amount", "Currency", "Reference"];

export const PAY_RUN_FILE_COLUMNS = [
  "Pay run",
  "Period start",
  "Period end",
  "Employee number",
  "Name",
  "Job",
  "Department",
  "Pay type",
  "Section",
  "Kind",
  "Line",
  "Hours or days",
  "Rate",
  "Amount",
  "Gross",
  "Deductions",
  "Net",
  "Employer cost",
  "Paid",
  "Currency",
];

/** The bank file's rows: everyone owed something with bank details kept; the others are counted apart. */
export function bankFileRows(run: Pick<PayRunRecord, "number" | "lines">, currency: string): { rows: unknown[][]; withoutBank: number } {
  let withoutBank = 0;
  const rows: unknown[][] = [];
  for (const line of run.lines) {
    if (!(line.net > 0)) continue;
    if (!line.bank?.accountNumber) {
      withoutBank += 1;
      continue;
    }
    rows.push([
      line.employeeCode,
      line.employeeName,
      line.bank.accountName || line.employeeName,
      line.bank.bankName ?? "",
      line.bank.accountNumber,
      line.bank.routing ?? "",
      line.net,
      currency,
      `${run.number} ${line.employeeCode}`,
    ]);
  }
  return { rows, withoutBank };
}

export function payRunFileRows(run: Pick<PayRunRecord, "number" | "periodStart" | "periodEnd" | "lines">, currency: string): unknown[][] {
  return run.lines.flatMap((line) =>
    line.items.map((item) => [
      run.number,
      run.periodStart,
      run.periodEnd,
      line.employeeCode,
      line.employeeName,
      line.jobTitle ?? "",
      line.departmentName ?? "",
      line.payType,
      item.section,
      item.kind,
      item.name,
      item.quantity ?? "",
      item.rate ?? "",
      item.amount,
      line.gross,
      line.deductions,
      line.net,
      line.employerCost,
      line.paid,
      currency,
    ]),
  );
}

export type PayRunFileKind = "bank" | "lines";

/** A run's file as CSV text with its name; the bank file only once it is approved. */
export async function payRunFile(run: PayRunRecord, kind: PayRunFileKind, currency: string, actor: { audit: AuditContext }): Promise<{ filename: string; csv: string }> {
  if (kind === "bank" && !POSTED.includes(run.status)) throw new ConflictError("The bank file is made once the pay run is approved");
  const file =
    kind === "bank"
      ? (() => {
          const { rows, withoutBank } = bankFileRows(run, currency);
          return { filename: `${safeFilename(`bank-${run.number}`)}.csv`, csv: buildCsv(BANK_FILE_COLUMNS, rows), rows: rows.length, withoutBank };
        })()
      : (() => {
          const rows = payRunFileRows(run, currency);
          return { filename: `${safeFilename(`pay-run-${run.number}`)}.csv`, csv: buildCsv(PAY_RUN_FILE_COLUMNS, rows), rows: rows.length, withoutBank: 0 };
        })();
  await audit(actor.audit, {
    action: "EXPORT",
    resource: "payRun",
    resourceId: run._id,
    resourceName: run.number,
    changes: {
      summary:
        kind === "bank"
          ? `Made the bank file of ${run.number}: ${file.rows} ${file.rows === 1 ? "person" : "people"}${file.withoutBank ? `, ${file.withoutBank} without bank details left out` : ""}`
          : `Exported the lines of ${run.number} (${file.rows} rows)`,
    },
    metadata: { kind: kind === "bank" ? "pay_run_bank_file" : "pay_run_file" },
  });
  return { filename: file.filename, csv: file.csv };
}

/**
 * BT Wave 3 Lane H6 (D-790): the folio reconciliation's wire shape and the PMS reports' links into the report path (the
 * Reports hub's operations group: each one read there and exported as CSV, PDF or Excel), pure.
 */

export interface FolioReconciliation {
  fromDay: string;
  toDay: string;
  locationId: string | null;
  checks: Array<{ key: "roomNights" | "finalBills" | "billedLines" | "ledgerVsEvents" | "eventsVsFolios"; expected: string; actual: string; difference: string; matches: boolean }>;
  ledger: { journal: string; events: string; unposted: string; unpostedRows: number; openFolios: string; openFolioCount: number; heldDeposits: string };
  differences: Array<{ kind: "room_night" | "final_bill" | "billed_lines" | "unposted"; reference: string; detail: string; expected: string; actual: string; difference: string }>;
  totalDifferences: number;
}

export const PMS_REPORT_KEYS = ["hotel-occupancy", "hotel-movement", "hotel-housekeeping", "hotel-out-of-order", "hotel-folio-reconciliation"] as const;
export type PmsReportKey = (typeof PMS_REPORT_KEYS)[number];

const dayBefore = (day: string): string => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
};

/** A PMS report in the Reports hub for the period (`toDay` exclusive becomes the hub's inclusive `to`) and branch. */
export function pmsReportHref(key: PmsReportKey, period: { fromDay: string; toDay: string }, branchId: string): string {
  const params = new URLSearchParams({ report: key, from: period.fromDay, to: dayBefore(period.toDay) });
  if (branchId) params.set("location", branchId);
  // HC lane E (D-814, HC-17): the PMS reports sit in the Hotel group.
  return `/reports/hotel?${params.toString()}`;
}

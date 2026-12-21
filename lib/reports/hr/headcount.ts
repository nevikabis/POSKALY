import "server-only";

import * as z from "zod";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import type { ReportRow } from "@/lib/reports/report-types";
import { reportPeople, type HrReportPerson } from "@/lib/reports/hr/hr-report-data";

/**
 * Headcount (docs/HRM_PLAN.md §4.16, W2-D): the people at the start and the
 * end of a period, who joined and who left, by home branch or department.
 * At the start + joined − left = at the end, row by row:
 *
 *   at the start  joined before the first day, still employed on it
 *   joined        joining day in the period
 *   left          last day in the period
 *   at the end    joined by the last day, still employed after it
 */

type Counts = { headcountStart: number; joined: number; left: number; headcountEnd: number };

export function headcountOf(person: Pick<HrReportPerson, "hireDate" | "endDate">, from: string, to: string): Counts {
  const { hireDate, endDate } = person;
  return {
    headcountStart: hireDate < from && (!endDate || endDate >= from) ? 1 : 0,
    joined: hireDate >= from && hireDate <= to ? 1 : 0,
    left: endDate && endDate >= from && endDate <= to ? 1 : 0,
    headcountEnd: hireDate <= to && (!endDate || endDate > to) ? 1 : 0,
  };
}

export const hrHeadcount = defineReport({
  key: "hr-headcount",
  params: z.object({ groupBy: z.enum(["location", "department"]).default("location") }),
  run: async (input, viewer, clock) => {
    const { from, to } = input.period!;
    const people = await reportPeople(viewer, input.locationId, { from, to });
    const byDepartment = input.params.groupBy === "department";
    const groups = new Map<string, { name: string | null; counts: Counts }>();
    for (const person of people) {
      const key = byDepartment ? (person.departmentId ?? "") : person.homeLocationId;
      const group = groups.get(key) ?? { name: byDepartment ? person.departmentName : person.homeName, counts: { headcountStart: 0, joined: 0, left: 0, headcountEnd: 0 } };
      const counts = headcountOf(person, from, to);
      for (const field of Object.keys(counts) as Array<keyof Counts>) group.counts[field] += counts[field];
      groups.set(key, group);
    }
    const column = byDepartment ? "department" : "branch";
    const rows: ReportRow[] = [...groups.entries()]
      .sort(([a, x], [b, y]) => (a === "" ? 1 : 0) - (b === "" ? 1 : 0) || (x.name ?? "").localeCompare(y.name ?? ""))
      .map(([key, group]) => ({
        cells: { [column]: key === "" ? "reports.values.noDepartment" : (group.name ?? ""), ...group.counts },
        translate: key === "" ? [column] : undefined,
        style: key === "" ? "muted" : undefined,
      }));
    const total = (field: keyof Counts) => rows.reduce((sum, row) => sum + Number(row.cells[field] ?? 0), 0);
    return {
      ...resultFrame("hr-headcount", input, viewer, clock),
      columns: [
        { key: column, kind: "text" },
        { key: "headcountStart", kind: "number" },
        { key: "joined", kind: "number" },
        { key: "left", kind: "number" },
        { key: "headcountEnd", kind: "number" },
      ],
      rows: rows.slice(0, input.limit),
      totals: rows.length ? { headcountStart: total("headcountStart"), joined: total("joined"), left: total("left"), headcountEnd: total("headcountEnd") } : null,
      notes: [{ key: "reports.notes.hrHeadcount" }],
      totalRows: rows.length,
    };
  },
});

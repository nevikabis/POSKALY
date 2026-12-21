import type { Translate } from "@/lib/accounting/statements/statement-text";
import { safeFilename, type ExportColumn, type ExportRow, type ReportDocument } from "@/lib/exports/report-document";
import { paidMinutes, shiftTimeText } from "@/lib/hr/roster-rules";
import type { RosterWeek } from "@/lib/hr/roster";

/**
 * The roster's week as a file (§4.5): the grid of the screen, one row per
 * person and one column per day, for the PDF (landscape) and the CSV. Only
 * published shifts: a printed roster goes on the wall, and a draft is not yet
 * anybody's shift. A cell is the shift's times and its label; a day off on
 * approved leave says so; a holiday is in its column's heading.
 *
 * Pure: lib/hr/roster.ts reads the week, the route translates.
 */

export interface RosterPrintContext {
  t: Translate;
  locale: string;
  direction: "ltr" | "rtl";
  businessName: string;
  branchName: string;
  generatedAt: string;
  /** Drafts of the week left out of the file. */
  drafts: number;
}

const hours = (minutes: number) => Math.round((minutes / 60) * 100) / 100;

export function rosterDocument(week: RosterWeek, ctx: RosterPrintContext): ReportDocument {
  const { t } = ctx;
  const dayName = new Intl.DateTimeFormat(`${ctx.locale}-u-nu-latn`, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const longDay = new Intl.DateTimeFormat(`${ctx.locale}-u-nu-latn`, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const asDate = (day: string) => new Date(`${day}T00:00:00.000Z`);
  const published = week.shifts.filter((shift) => shift.status === "published");
  const templateNames = new Map(week.templates.map((template) => [template._id, template.name]));

  const columns: ExportColumn[] = [
    { key: "employee", label: t("hr.roster.print.employee", "Employee") },
    { key: "code", label: t("hr.roster.print.code", "No.") },
    ...week.days.map((day) => {
      const holiday = week.holidays.find((entry) => entry.day === day);
      return { key: day, label: holiday ? `${dayName.format(asDate(day))} · ${holiday.name}` : dayName.format(asDate(day)) };
    }),
    { key: "hours", label: t("hr.roster.print.hours", "Hours"), kind: "number" },
  ];

  const dayTotals = new Map<string, number>();
  let grandTotal = 0;
  const rows: ExportRow[] = week.employees.map((employee) => {
    const cells: ExportRow["cells"] = { employee: employee.name, code: employee.code };
    let minutes = 0;
    for (const day of week.days) {
      const own = published.filter((shift) => shift.employeeId === employee._id && shift.day === day);
      if (own.length > 0) {
        cells[day] = own
          .map((shift) => {
            const name = shift.label ?? (shift.templateId ? templateNames.get(shift.templateId) : undefined);
            return name ? `${shiftTimeText(shift, week.timeZone)} ${name}` : shiftTimeText(shift, week.timeZone);
          })
          .join("; ");
        const worked = own.reduce((sum, shift) => sum + paidMinutes(shift), 0);
        minutes += worked;
        dayTotals.set(day, (dayTotals.get(day) ?? 0) + worked);
      } else {
        const leave = week.leave.find((entry) => entry.employeeId === employee._id && entry.day === day);
        cells[day] = leave ? t("hr.roster.print.onLeave", "Leave: {type}", { type: leave.typeName }) : "";
      }
    }
    grandTotal += minutes;
    cells.hours = hours(minutes);
    return { cells };
  });
  rows.push({
    style: "total",
    cells: {
      employee: t("hr.roster.print.total", "Total hours"),
      code: "",
      ...Object.fromEntries(week.days.map((day) => [day, dayTotals.has(day) ? String(hours(dayTotals.get(day)!)) : ""])),
      hours: hours(grandTotal),
    },
  });

  const range = `${longDay.format(asDate(week.days[0]!))} – ${longDay.format(asDate(week.days[6]!))}`;
  return {
    title: t("hr.roster.print.title", "Roster"),
    business: ctx.businessName,
    meta: [
      { label: t("hr.roster.print.branch", "Branch"), value: ctx.branchName },
      { label: t("hr.roster.print.week", "Week"), value: range },
      { label: t("hr.roster.print.timeZone", "Times in"), value: week.timeZone },
    ],
    currency: "",
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [
      {
        columns,
        rows,
        note:
          ctx.drafts > 0
            ? t("hr.roster.print.draftsLeftOut", "{count, plural, one {# shift not yet published is} other {# shifts not yet published are}} not in this file.", {
                count: ctx.drafts,
              })
            : undefined,
      },
    ],
    footer: t("hr.roster.print.generated", "Generated {at}", { at: ctx.generatedAt }),
    filename: safeFilename(`roster-${ctx.branchName}-${week.weekStart}`),
  };
}

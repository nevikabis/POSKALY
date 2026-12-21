"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Check } from "@/components/icons/i/check";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { Copy } from "@/components/icons/i/copy";
import { Download } from "@/components/icons/i/download";
import { FileText } from "@/components/icons/i/file-text";
import { LayoutTemplate } from "@/components/icons/i/layout-template";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Printer } from "@/components/icons/i/printer";
import { Send } from "@/components/icons/i/send";
import { useTranslations } from "next-intl";
import { useReportDownload } from "@/components/accounting/statements/statement-ui";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import type { HrContentProps } from "@/components/hr/hr-tab-props";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRequestKey } from "@/hooks/use-request-key";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import { addDays } from "@/lib/dates/business-time";
import type { CopySkip, RosterShiftRow, RosterWeek } from "@/lib/hr/roster";
import { minuteText, paidMinutes, shiftTimeText, type RosterCheck } from "@/lib/hr/roster-rules";
import { cn } from "@/lib/utils";
import { RosterAvailabilityLayer } from "./availability-layer";
import { RosterOpenShifts } from "./open-shifts";
import { PublishDialog } from "./publish-dialog";
import { RosterStaffingRow } from "./staffing-row";
import { ShiftDialog, type ShiftDialogTarget } from "./shift-dialog";
import { ShiftTemplatesDialog } from "./shift-templates-dialog";
import { SwapRequests } from "./swap-requests";
import { COLOUR_CHIP, useDayFormat, useHoursFormat, useIssueText } from "./roster-ui";

/** The branch and week in the address (`?branch=&week=`), so a link or a reload lands on them. */
function readAddress(): { branch?: string; week?: string } {
  if (typeof window === "undefined") return {};
  const params = new URL(window.location.href).searchParams;
  return { branch: params.get("branch") ?? undefined, week: params.get("week") ?? undefined };
}

function writeAddress(branch: string | null, week: string | null) {
  const url = new URL(window.location.href);
  if (branch) url.searchParams.set("branch", branch);
  else url.searchParams.delete("branch");
  if (week) url.searchParams.set("week", week);
  else url.searchParams.delete("week");
  window.history.replaceState(window.history.state, "", url);
}

// i18n-prefix: hr.roster.copy.reasons.
const SKIP_FALLBACK: Record<CopySkip["reason"], string> = {
  ended: "no longer works here",
  on_leave: "on leave",
  exists: "already has this shift",
};

/**
 * HR → Roster (docs/HRM_PLAN.md §4.5, P17): a branch's week, people down the
 * side and the seven days across, each shift a chip in its template's colour,
 * the week's hours at the end. With `hr.manage_roster`: click a day to add a
 * shift, a chip to change it, templates, "Copy last week" and "Publish"
 * (drafts dashed until then). Everyone with `hr.view` sees the published
 * week and can print it.
 */
export function RosterContent({ permissions, features = [] }: HrContentProps): ReactNode {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const { weekday, dayMonth, long, range } = useDayFormat();
  const hours = useHoursFormat();
  const issueText = useIssueText();
  const canManage = hasPermission(permissions, "hr.manage_roster");
  const copyKey = useRequestKey("hr-roster-copy");

  const [address, setAddress] = useState<{ branch?: string; week?: string } | null>(null);
  const [week, setWeek] = useState<RosterWeek | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [dialog, setDialog] = useState<ShiftDialogTarget | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [copying, setCopying] = useState(false);
  const [copyResult, setCopyResult] = useState<{ created: number; skipped: CopySkip[] } | null>(null);

  useEffect(() => setAddress(readAddress()), []);

  const load = useCallback(async (branch?: string, day?: string) => {
    setLoading(true);
    try {
      const result = await apiClient.get<RosterWeek>("/api/hr/roster", { query: { locationId: branch, week: day } });
      setWeek(result);
      setFailed(false);
      writeAddress(result.locationId, result.weekStart === weekOfToday(result) ? null : result.weekStart);
    } catch (error) {
      setFailed(true);
      toast.error(describeApiError(error, tSafe("hr.roster.loadFailed", "The roster could not be loaded")));
    } finally {
      setLoading(false);
    }
  }, [tSafe]);

  useEffect(() => {
    if (address) void load(address.branch, address.week);
  }, [address, load]);

  const reload = useCallback(() => void load(week?.locationId ?? undefined, week?.weekStart), [load, week?.locationId, week?.weekStart]);

  const downloadParams = useMemo(
    () => (week?.locationId ? { locationId: week.locationId, week: week.weekStart } : ({} as Record<string, string>)),
    [week?.locationId, week?.weekStart],
  );
  const { busy: downloading, download } = useReportDownload("/api/hr/roster/export", downloadParams);

  const copyLastWeek = async () => {
    if (!week?.locationId) return;
    setCopying(true);
    try {
      const result = await apiClient.post<{ created: number; skipped: CopySkip[] }>(
        "/api/hr/roster/copy",
        { locationId: week.locationId, week: week.weekStart },
        { headers: { "Idempotency-Key": copyKey.current() } },
      );
      copyKey.settle();
      copyKey.reset();
      if (result.skipped.length > 0) setCopyResult(result);
      else if (result.created === 0) toast.info(tSafe("hr.roster.copy.nothing", "The week before has no shifts to copy."));
      else toast.success(tSafe("hr.roster.copy.done", "{count, plural, one {# shift copied as a draft} other {# shifts copied as drafts}}", { count: result.created }));
      reload();
    } catch (error) {
      copyKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.roster.copy.failed", "The week before was not copied")));
    } finally {
      setCopying(false);
    }
  };

  const onShiftSaved = (issues?: RosterCheck) => {
    if (issues?.blocking.length) toast.warning(tSafe("hr.roster.dialog.overlapWarning", "This shift overlaps another; the week cannot be published until that is fixed."));
    else if (issues?.warnings.length) toast.warning(issueText(issues.warnings[0]!));
    reload();
  };

  if (!week) {
    return failed ? (
      <div className="text-muted-foreground rounded-md border p-6 text-sm">
        {tSafe("hr.roster.loadFailed", "The roster could not be loaded")}
        <Button type="button" variant="link" onClick={() => void load(address?.branch, address?.week)}>
          {tSafe("hr.roster.retry", "Try again")}
        </Button>
      </div>
    ) : (
      <div className="text-muted-foreground flex items-center gap-2 py-10 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" />
      </div>
    );
  }

  const branchName = week.branches.find((branch) => branch._id === week.locationId)?.name ?? "";
  const shiftsOf = (employeeId: string, day: string) => week.shifts.filter((shift) => shift.employeeId === employeeId && shift.day === day);
  const leaveOf = (employeeId: string, day: string) => week.leave.find((entry) => entry.employeeId === employeeId && entry.day === day);
  // HRM2 §4.16: their availability that day (only while it is switched on).
  const availabilityOf = (employeeId: string, day: string) => (week.availability ?? []).filter((entry) => entry.employeeId === employeeId && entry.day === day);
  const availabilityText = (entry: NonNullable<RosterWeek["availability"]>[number]) => {
    const time = entry.fromMinute === null || entry.toMinute === null ? tSafe("hr.availability.allDay", "all day") : `${minuteText(entry.fromMinute)}–${minuteText(entry.toMinute)}`;
    return entry.kind === "unavailable"
      ? tSafe("hr.availability.cellUnavailable", "Cannot work: {time}", { time })
      : tSafe("hr.availability.cellPrefer", "Would rather: {time}", { time });
  };
  const holidayOf = (day: string) => week.holidays.find((entry) => entry.day === day);
  const minutesOf = (shifts: readonly RosterShiftRow[]) => shifts.reduce((sum, shift) => sum + paidMinutes(shift), 0);
  const totalMinutes = minutesOf(week.shifts);
  const people = new Set(week.shifts.map((shift) => shift.employeeId)).size;

  return (
    <div className="space-y-4" data-testid="hr-roster">
      <div className="flex flex-wrap items-end gap-2">
        {week.branches.length > 1 ? (
          <div className="min-w-[12rem]">
            <NativeSelect value={week.locationId ?? ""} aria-label={tSafe("hr.roster.branch", "Branch")} onChange={(event) => void load(event.target.value, week.weekStart)}>
              {week.branches.map((branch) => (
                <option key={branch._id} value={branch._id}>
                  {branch.name}
                </option>
              ))}
            </NativeSelect>
          </div>
        ) : null}
        <div className="flex items-center gap-1">
          <Button type="button" size="icon" variant="outline" aria-label={tSafe("hr.roster.previousWeek", "Previous week")} onClick={() => void load(week.locationId ?? undefined, addDays(week.weekStart, -7))}>
            <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
          </Button>
          <Button type="button" variant="outline" onClick={() => void load(week.locationId ?? undefined, week.today)}>
            {tSafe("hr.roster.thisWeek", "This week")}
          </Button>
          <Button type="button" size="icon" variant="outline" aria-label={tSafe("hr.roster.nextWeek", "Next week")} onClick={() => void load(week.locationId ?? undefined, addDays(week.weekStart, 7))}>
            <ChevronRight className="h-4 w-4 rtl:rotate-180" />
          </Button>
          <div className="w-40">
            <DateField value={week.weekStart} onChange={(day) => day && void load(week.locationId ?? undefined, day)} />
          </div>
        </div>
        <p className="text-muted-foreground text-sm font-medium">{range(week.days[0]!, week.days[6]!)}</p>
        {loading ? <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" /> : null}
        <div className="ms-auto flex flex-wrap gap-2">
          {canManage ? (
            <>
              <Button type="button" variant="outline" onClick={() => setTemplatesOpen(true)} data-testid="roster-templates">
                <LayoutTemplate className="me-1.5 h-4 w-4" />
                {tSafe("hr.roster.templates.button", "Templates")}
              </Button>
              <Button type="button" variant="outline" disabled={copying || !week.locationId} onClick={() => void copyLastWeek()} data-testid="roster-copy">
                {copying ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <Copy className="me-1.5 h-4 w-4" />}
                {tSafe("hr.roster.copy.button", "Copy last week")}
              </Button>
            </>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" disabled={downloading !== null || !week.locationId}>
                {downloading ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <Printer className="me-1.5 h-4 w-4" />}
                {tSafe("hr.roster.print.button", "Print")}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => void download("pdf")}>
                <FileText className="me-2 h-4 w-4" />
                {tSafe("accounting.statements.downloadPdf", "PDF")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => void download("csv")}>
                <Download className="me-2 h-4 w-4" />
                {tSafe("accounting.statements.downloadCsv", "CSV")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {/* "Published" is a state, so it is a status pill; the one blue button is Publish, while something waits (S-C-5). */}
          {canManage ? (
            week.drafts > 0 ? (
              <Button type="button" disabled={!week.locationId} onClick={() => setPublishOpen(true)} data-testid="roster-publish">
                <Send className="me-1.5 h-4 w-4" />
                {tSafe("hr.roster.publish.buttonCount", "Publish ({count})", { count: week.drafts })}
              </Button>
            ) : (
              <Badge variant="success" data-testid="roster-published">
                <Check aria-hidden />
                {tSafe("hr.roster.publish.buttonDone", "Published")}
              </Badge>
            )
          ) : null}
        </div>
      </div>

      <StatStrip>
        <StatStripCell label={tSafe("hr.roster.stats.people", "People on shift")} value={String(people)} />
        <StatStripCell label={tSafe("hr.roster.stats.shifts", "Shifts")} value={String(week.shifts.length)} />
        <StatStripCell label={tSafe("hr.roster.stats.hours", "Hours")} value={hours(totalMinutes)} />
        {canManage ? <StatStripCell label={tSafe("hr.roster.stats.drafts", "Not yet published")} value={String(week.drafts)} tone={week.drafts > 0 ? "rose" : undefined} /> : null}
      </StatStrip>

      {/* HRM2 (docs/HRM2_PLAN.md §4.17): people needed against people on, while it is switched on (W2-C). */}
      {week.locationId && features.includes("staffing") ? <RosterStaffingRow locationId={week.locationId} weekStart={week.weekStart} /> : null}

      {!week.locationId ? (
        <p className="text-muted-foreground rounded-md border p-6 text-sm">{tSafe("hr.roster.noBranch", "There is no branch to plan a roster for.")}</p>
      ) : week.employees.length === 0 ? (
        <p className="text-muted-foreground rounded-md border p-6 text-sm">
          {tSafe("hr.roster.noPeople", "Nobody works at {branch} this week. People are added to a branch on their HR file.", { branch: branchName })}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full min-w-[56rem] border-collapse text-sm" data-testid="roster-grid">
            <thead>
              <tr className="bg-muted/50 border-b">
                <th className="w-48 px-3 py-2 text-start font-medium">{tSafe("hr.roster.print.employee", "Employee")}</th>
                {week.days.map((day) => {
                  const holiday = holidayOf(day);
                  return (
                    <th key={day} className={cn("px-2 py-2 text-start align-top font-medium", day === week.today && "bg-primary/5")}>
                      <span className="block">{`${weekday(day)} ${dayMonth(day)}`}</span>
                      {holiday ? <span className="block truncate text-xs font-normal text-amber-700 dark:text-amber-400" title={holiday.name}>{holiday.name}</span> : null}
                    </th>
                  );
                })}
                <th className="w-20 px-3 py-2 text-end font-medium">{tSafe("hr.roster.print.hours", "Hours")}</th>
              </tr>
            </thead>
            <tbody>
              {week.employees.map((employee) => {
                const own = week.shifts.filter((shift) => shift.employeeId === employee._id);
                return (
                  <tr key={employee._id} className="border-b last:border-b-0">
                    <td className="px-3 py-2 align-top">
                      <span className="block font-medium">{employee.name}</span>
                      <span className="text-muted-foreground block text-xs">{[employee.code, employee.jobTitle].filter(Boolean).join(" · ")}</span>
                      <span className="mt-1 flex flex-wrap gap-1">
                        {!employee.isHome ? <Badge variant="outline">{tSafe("hr.roster.otherBranch", "Other branch")}</Badge> : null}
                        {employee.status === "ended" ? <Badge variant="outline">{tSafe("hr.roster.left", "Left")}</Badge> : null}
                      </span>
                    </td>
                    {week.days.map((day) => {
                      const shifts = shiftsOf(employee._id, day);
                      const leave = leaveOf(employee._id, day);
                      return (
                        <td key={day} className={cn("group px-1.5 py-1.5 align-top", day === week.today && "bg-primary/5")}>
                          <div className="flex min-h-[3rem] flex-col gap-1">
                            {leave ? (
                              <span className="rounded border border-dashed px-1.5 py-0.5 text-xs text-muted-foreground" title={leave.typeName}>
                                {tSafe("hr.roster.onLeave", "Leave: {type}", { type: leave.typeName })}
                              </span>
                            ) : null}
                            {availabilityOf(employee._id, day).map((entry, index) => (
                              <span
                                key={`availability-${index}`}
                                className={cn(
                                  "rounded border px-1.5 py-0.5 text-xs",
                                  entry.kind === "unavailable"
                                    ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200"
                                    : "border-dashed text-muted-foreground",
                                )}
                                title={entry.note ?? undefined}
                                data-testid="roster-availability-mark"
                              >
                                {availabilityText(entry)}
                              </span>
                            ))}
                            {shifts.map((shift) => (
                              <button
                                key={shift._id}
                                type="button"
                                disabled={!canManage}
                                onClick={() => setDialog({ mode: "edit", employeeName: employee.name, shift })}
                                className={cn(
                                  "rounded border px-1.5 py-1 text-start text-xs leading-tight",
                                  COLOUR_CHIP[shift.colour],
                                  shift.status === "draft" && "border-dashed opacity-80",
                                  canManage && "hover:ring-primary/40 cursor-pointer hover:ring-2",
                                )}
                                title={shift.note ?? undefined}
                                data-testid="roster-shift"
                              >
                                <span className="block font-medium tabular-nums">{shiftTimeText(shift, week.timeZone)}</span>
                                {shift.label ? <span className="block truncate">{shift.label}</span> : null}
                                {shift.status === "draft" ? <span className="block text-[10px] uppercase opacity-70">{tSafe("hr.roster.draft", "Draft")}</span> : null}
                              </button>
                            ))}
                            {canManage ? (
                              <button
                                type="button"
                                aria-label={tSafe("hr.roster.addShiftFor", "Add a shift for {name} on {day}", { name: employee.name, day: long(day) })}
                                onClick={() => setDialog({ mode: "new", employeeId: employee._id, employeeName: employee.name, day })}
                                className={cn(
                                  "text-muted-foreground hover:bg-muted flex items-center justify-center rounded border border-dashed py-1 text-xs",
                                  shifts.length > 0 || leave ? "opacity-0 group-hover:opacity-100 focus:opacity-100" : "",
                                )}
                                data-testid="roster-add"
                              >
                                <Plus className="h-3.5 w-3.5" />
                              </button>
                            ) : null}
                          </div>
                        </td>
                      );
                    })}
                    <td className="px-3 py-2 text-end align-top font-medium tabular-nums">{hours(minutesOf(own))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* HRM2 (§4.16): open shifts and availability, each while it is switched on (W2-C). */}
      {week.locationId && features.includes("openShifts") ? (
        <RosterOpenShifts locationId={week.locationId} weekStart={week.weekStart} canManage={canManage} onChanged={reload} />
      ) : null}
      {week.locationId && features.includes("availability") ? <RosterAvailabilityLayer locationId={week.locationId} weekStart={week.weekStart} onChanged={reload} /> : null}

      {week.locationId ? <SwapRequests locationId={week.locationId} onChanged={reload} /> : null}

      {week.locationId ? (
        <>
          <ShiftDialog target={dialog} locationId={week.locationId} timeZone={week.timeZone} templates={week.templates} onOpenChange={(open) => !open && setDialog(null)} onSaved={onShiftSaved} />
          <PublishDialog
            open={publishOpen}
            locationId={week.locationId}
            branchName={branchName}
            week={week.weekStart}
            days={week.days}
            onOpenChange={setPublishOpen}
            onPublished={reload}
          />
        </>
      ) : null}
      <ShiftTemplatesDialog open={templatesOpen} onOpenChange={setTemplatesOpen} onChanged={reload} />

      <Dialog open={copyResult !== null} onOpenChange={(open) => !open && setCopyResult(null)}>
        <DialogContent className="sm:max-w-md" data-testid="roster-copy-result">
          <DialogHeader>
            <DialogTitle>{tSafe("hr.roster.copy.resultTitle", "Copied from last week")}</DialogTitle>
            <DialogDescription>
              {tSafe("hr.roster.copy.done", "{count, plural, one {# shift copied as a draft} other {# shifts copied as drafts}}", { count: copyResult?.created ?? 0 })}
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm font-medium">{tSafe("hr.roster.copy.skippedTitle", "Left out")}</p>
          <ul className="max-h-64 space-y-1 overflow-y-auto text-sm">
            {copyResult?.skipped.map((skip, index) => (
              <li key={`${skip.employeeId}-${skip.day}-${index}`}>
                {`${skip.name} · ${long(skip.day)} · ${tSafe(`hr.roster.copy.reasons.${skip.reason}`, SKIP_FALLBACK[skip.reason])}`}
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button type="button" onClick={() => setCopyResult(null)}>
              {tSafe("hr.roster.ok", "OK")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** The first day of this week, from the week the server answered (its seven days and today). */
function weekOfToday(week: RosterWeek): string {
  const index = week.days.indexOf(week.today);
  if (index >= 0) return week.days[0]!;
  // Today is in another week: count back to its first day from the same weekday as this week's first.
  const first = week.days[0]!;
  const diff = Math.round((Date.parse(`${week.today}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / 86_400_000);
  return addDays(first, Math.floor(diff / 7) * 7);
}

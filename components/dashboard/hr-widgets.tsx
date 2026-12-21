import { AlarmClock } from "@/components/icons/i/alarm-clock";
import { Banknote } from "@/components/icons/i/banknote";
import { BarChart3 } from "@/components/icons/i/bar-chart-3";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { CalendarDays } from "@/components/icons/i/calendar-days";
import { CalendarOff } from "@/components/icons/i/calendar-off";
import { ClipboardCheck } from "@/components/icons/i/clipboard-check";
import { Clock } from "@/components/icons/i/clock";
import { FileClock } from "@/components/icons/i/file-clock";
import { Hourglass } from "@/components/icons/i/hourglass";
import { UserCheck } from "@/components/icons/i/user-check";
import { UserRoundCheck } from "@/components/icons/i/user-round-check";
import { Users } from "@/components/icons/i/users";
import { UserX } from "@/components/icons/i/user-x";
import Link from "@/components/language/link";
import { DashboardStatCard } from "@/components/common/dashboard-stat-card";
import type { SectionProps } from "@/components/dashboard/dashboard-sections";
import { Initials, ROW, RowAction, StatusPill, WidgetClear, WidgetEmpty, WidgetFigure, WidgetFrame, WidgetList, type PillTone } from "@/components/dashboard/widget-frame";
import {
  attendanceTrend,
  clockedInNow,
  documentsRunningOut,
  HR_LEAVE_AHEAD_DAYS,
  HR_TREND_DAYS,
  hoursToFix,
  hrFigures,
  leaveAhead,
  myShiftToday,
  payrollStatus,
  pendingLeave,
  todayBoard,
  type TodayPerson,
} from "@/lib/dashboard/hr-data";
import type { DashboardFocus } from "@/lib/dashboard/widgets";
import type { PayRunStatus } from "@/lib/hr/hr-values";
import { formatCurrency } from "@/lib/intl/money";
import type { ReportTranslate } from "@/lib/reports/report-text";
import { cn } from "@/lib/utils";

/**
 * The HR widgets (docs/HRM_PLAN.md §4.16, W2-D): who is at work now, today's
 * attendance and the leave waiting, on the manager's and the owner's
 * overview and on the HR dashboard, with today's counts, the last days, the
 * leave ahead, the hours to fix, the documents running out and where payroll
 * stands; and the signed-in person's own shift on the till home (P32). Shown
 * only while HR is on (lib/dashboard/widgets.ts `feature`); names and times
 * only, but for the payroll widget, which takes `hr.view_pay`.
 */

type HrWidgetProps = SectionProps & { focus?: DashboardFocus };

const MAX_PEOPLE = 6;

const count = (value: number, locale: string) => new Intl.NumberFormat(`${locale}-u-nu-latn`).format(value);

function time(iso: string, props: Pick<SectionProps, "locale">, timeZone: string) {
  return new Intl.DateTimeFormat(`${props.locale}-u-nu-latn`, { hour: "numeric", minute: "2-digit", timeZone }).format(new Date(iso));
}

function dayLabel(day: string, locale: string) {
  return new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${day}T00:00:00.000Z`));
}

/** The overview draws its panels in the design's look (an accent disc); the other jobs in the plain one. */
const look = (props: HrWidgetProps) => (props.focus === "overview" ? { accent: "" } : {});

/** The HR dashboard's figures: how many work here, and how today stands. */
export async function HrCards(props: HrWidgetProps) {
  const { t, locale } = props;
  const figures = await hrFigures(props.scope);
  const figure = (value: number) => count(value, locale);
  return (
    <>
      <DashboardStatCard data-testid="dashboard-hr-employed" href="/hr/employees" icon={<Users />} label={t("hr.common.pages.employees.title")} value={figure(figures.employed)} />
      <DashboardStatCard data-testid="dashboard-hr-present" href="/hr/attendance" icon={<UserCheck />} tone="success" label={t("hr.timesheets.columns.present")} value={figure(figures.present)} />
      <DashboardStatCard
        data-testid="dashboard-hr-not-in"
        href="/hr/attendance"
        icon={<Hourglass />}
        tone={figures.notIn > 0 ? "warning" : "success"}
        label={t("hr.attendance.today.stats.notIn")}
        value={figure(figures.notIn)}
      />
      <DashboardStatCard
        data-testid="dashboard-hr-late"
        href="/hr/attendance"
        icon={<AlarmClock />}
        tone={figures.late > 0 ? "warning" : "success"}
        label={t("hr.attendance.today.stats.late")}
        value={figure(figures.late)}
      />
      <DashboardStatCard
        data-testid="dashboard-hr-absent"
        href="/hr/attendance"
        icon={<UserX />}
        tone={figures.absent > 0 ? "danger" : "success"}
        label={t("hr.attendance.today.stats.absent")}
        value={figure(figures.absent)}
        subLabel={t("dashboard.widgets.hrCards.absentYesterday", { count: figure(figures.absentYesterday) })}
      />
      <DashboardStatCard
        data-testid="dashboard-hr-on-leave"
        href="/hr/leave?tab=calendar"
        icon={<CalendarOff />}
        tone="neutral"
        label={t("hr.attendance.today.stats.onLeave")}
        value={figure(figures.onLeave)}
      />
    </>
  );
}

export function HrCardsLoading({ t }: { t: ReportTranslate }) {
  return (
    <>
      <DashboardStatCard loading icon={<Users />} label={t("hr.common.pages.employees.title")} value={null} />
      <DashboardStatCard loading icon={<UserCheck />} label={t("hr.timesheets.columns.present")} value={null} />
      <DashboardStatCard loading icon={<Hourglass />} label={t("hr.attendance.today.stats.notIn")} value={null} />
      <DashboardStatCard loading icon={<AlarmClock />} label={t("hr.attendance.today.stats.late")} value={null} />
      <DashboardStatCard loading icon={<UserX />} label={t("hr.attendance.today.stats.absent")} value={null} />
      <DashboardStatCard loading icon={<CalendarOff />} label={t("hr.attendance.today.stats.onLeave")} value={null} />
    </>
  );
}

/** What keeps this pay period's hours from being paid: the same figures the Timesheets tab opens on. */
export async function HrHoursToFix(props: HrWidgetProps) {
  const { t, locale, scope } = props;
  const hours = await hoursToFix(scope);
  const rows: Array<{ key: string; label: string; value: number; tone: PillTone }> = [
    { key: "missing-out", label: t("hr.timesheets.columns.missingOut"), value: hours.missingOut, tone: "bad" },
    { key: "unconfirmed", label: t("myWork.hours.status.unconfirmed"), value: hours.unconfirmed, tone: "warning" },
    { key: "unapproved", label: t("hr.timesheets.columns.toApprove"), value: hours.unapproved, tone: "info" },
  ];
  const shown = rows.filter((row) => row.value > 0);
  return (
    <WidgetFrame
      testId="dashboard-hr-hours-to-fix"
      icon={<ClipboardCheck />}
      {...look(props)}
      title={t("dashboard.widgets.hrHoursToFix.title")}
      subtitle={t("hr.timesheets.presets.thisPeriod")}
      link={{ href: "/hr/attendance?tab=timesheets", label: t("hr.common.tabs.timesheets") }}
    >
      {shown.length === 0 ? (
        <WidgetClear testId="dashboard-hr-hours-clear">{t("dashboard.widgets.hrHoursToFix.clear")}</WidgetClear>
      ) : (
        <WidgetList>
          {shown.map((row) => (
            <li key={row.key} className={ROW} data-testid={`dashboard-hr-hours-${row.key}`}>
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{row.label}</span>
              <StatusPill tone={row.tone}>{count(row.value, locale)}</StatusPill>
            </li>
          ))}
        </WidgetList>
      )}
    </WidgetFrame>
  );
}

/**
 * The trend's parts, in the order they stack. Steps of their own, not the
 * status pills': checked together for colour vision and against both modes'
 * card surface, with a figure beside every bar, so none reads by colour alone.
 */
const TREND_PARTS = [
  { key: "onTime", mark: "bg-teal-600", label: "dashboard.widgets.hrTrend.onTime" },
  { key: "late", mark: "bg-amber-600", label: "hr.attendance.today.stats.late" },
  { key: "absent", mark: "bg-red-700", label: "hr.attendance.today.stats.absent" },
] as const;

/** Each of the last days as a row: a bar on one scale, and its figures beside it, so nothing waits on a hover. */
export async function HrTrend(props: HrWidgetProps) {
  const { t, locale, scope } = props;
  const days = await attendanceTrend(scope);
  const title = t("dashboard.widgets.hrTrend.title", { days: HR_TREND_DAYS });
  const most = Math.max(...days.map((day) => day.onTime + day.late + day.absent));
  const dayName = new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  return (
    <WidgetFrame testId="dashboard-hr-trend" icon={<BarChart3 />} {...look(props)} title={title}>
      {most === 0 ? (
        <WidgetEmpty icon={<BarChart3 />}>{t("dashboard.widgets.hrTrend.empty", { days: HR_TREND_DAYS })}</WidgetEmpty>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr className="text-xs text-muted-foreground">
                <th scope="col" className="pb-2 pe-3 text-start font-medium">
                  {t("hr.timesheets.columns.day")}
                </th>
                <td className="w-full pb-2" aria-hidden />
                {TREND_PARTS.map((part) => (
                  <th key={part.key} scope="col" className="whitespace-nowrap pb-2 ps-2 text-end font-medium sm:ps-3">
                    <span className="inline-flex items-center gap-1.5">
                      <span className={cn("size-2 rounded-full", part.mark)} aria-hidden />
                      {t(part.label)}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {days.map((day) => {
                const total = day.onTime + day.late + day.absent;
                return (
                  <tr key={day.day} className="border-t border-border/70 hover:bg-muted/40" data-testid="dashboard-hr-trend-day">
                    <th scope="row" className="whitespace-nowrap py-2 pe-3 text-start font-normal">
                      {day.day === scope.clock.today ? t("hr.timesheets.presets.today") : dayName.format(new Date(`${day.day}T00:00:00.000Z`))}
                    </th>
                    <td className="py-2" aria-hidden>
                      {/* On a phone the figures keep their room and the bar gives way, down to this. */}
                      <div className="min-w-10">
                        <div className="flex h-2 gap-0.5" style={{ width: `${(total / most) * 100}%` }}>
                          {TREND_PARTS.map((part) =>
                            day[part.key] > 0 ? (
                              <span
                                key={part.key}
                                className={cn("min-w-0.5 first:rounded-s-full last:rounded-e-full", part.mark)}
                                style={{ flexGrow: day[part.key], flexBasis: 0 }}
                                title={`${t(part.label)}: ${count(day[part.key], locale)}`}
                              />
                            ) : null,
                          )}
                        </div>
                      </div>
                    </td>
                    {TREND_PARTS.map((part) => (
                      <td key={part.key} className={cn("py-2 ps-2 text-end tabular-nums sm:ps-3", day[part.key] === 0 && "text-muted-foreground")}>
                        {count(day[part.key], locale)}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </WidgetFrame>
  );
}

/** Who is on leave today and in the next days, soonest first. */
export async function HrOnLeave(props: HrWidgetProps) {
  const { t, locale, scope } = props;
  const { total, requests } = await leaveAhead(scope);
  return (
    <WidgetFrame
      testId="dashboard-hr-on-leave-list"
      icon={<CalendarOff />}
      {...look(props)}
      title={t("hr.attendance.today.stats.onLeave")}
      subtitle={t("dashboard.widgets.hrOnLeave.subtitle", { days: HR_LEAVE_AHEAD_DAYS })}
      link={{ href: "/hr/leave?tab=calendar", label: t("hr.leave.tabs.calendar") }}
    >
      {requests.length === 0 ? (
        <WidgetEmpty icon={<CalendarOff />}>{t("dashboard.widgets.hrOnLeave.empty", { days: HR_LEAVE_AHEAD_DAYS })}</WidgetEmpty>
      ) : (
        <>
          <WidgetList>
            {requests.map((request) => (
              <li key={request.id} className={ROW} data-testid="dashboard-hr-on-leave-person">
                <Initials name={request.name} className="size-7" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{request.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {request.type} · {request.fromDay === request.toDay ? dayLabel(request.fromDay, locale) : `${dayLabel(request.fromDay, locale)} – ${dayLabel(request.toDay, locale)}`}
                  </span>
                </span>
                {request.fromDay <= scope.clock.today ? <StatusPill tone="info">{t("hr.timesheets.presets.today")}</StatusPill> : null}
              </li>
            ))}
          </WidgetList>
          {total > requests.length ? <p className="mt-1 text-xs text-muted-foreground">{t("dashboard.widgets.hrClockedIn.more", { count: count(total - requests.length, locale) })}</p> : null}
        </>
      )}
    </WidgetFrame>
  );
}

/** The documents of people still employed that ran out or are about to, each with the way to its file. */
export async function HrDocuments(props: HrWidgetProps) {
  const { t, locale, scope } = props;
  const { days, total, documents } = await documentsRunningOut(scope);
  return (
    <WidgetFrame
      testId="dashboard-hr-documents"
      icon={<FileClock />}
      {...look(props)}
      title={t("dashboard.widgets.hrDocuments.title")}
      subtitle={t("dashboard.widgets.hrDocuments.subtitle", { days })}
    >
      {documents.length === 0 ? (
        <WidgetClear testId="dashboard-hr-documents-clear">{t("dashboard.widgets.hrDocuments.empty", { days })}</WidgetClear>
      ) : (
        <>
          <WidgetList>
            {documents.map((document) => (
              <li key={document.id} className={ROW} data-testid="dashboard-hr-document">
                <Initials name={document.name} className="size-7" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{document.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{document.title}</span>
                </span>
                {document.expiresOn < scope.clock.today ? (
                  <StatusPill tone="bad">{t("hr.documents.expired")}</StatusPill>
                ) : (
                  <StatusPill tone="warning">{dayLabel(document.expiresOn, locale)}</StatusPill>
                )}
                <RowAction href={`/hr/employees/${document.employeeId}?tab=documents`}>{t("hr.documents.open")}</RowAction>
              </li>
            ))}
          </WidgetList>
          {total > documents.length ? <p className="mt-1 text-xs text-muted-foreground">{t("dashboard.widgets.hrClockedIn.more", { count: count(total - documents.length, locale) })}</p> : null}
        </>
      )}
    </WidgetFrame>
  );
}

const RUN_TONE: Record<PayRunStatus, PillTone> = { draft: "neutral", in_review: "warning", approved: "info", part_paid: "warning", paid: "good", void: "neutral" };

/** Where payroll stands: this period's run, what is still to do, and who no pay run would pay. */
export async function HrPayroll(props: HrWidgetProps) {
  const { t, locale, scope } = props;
  const status = await payrollStatus(scope);
  const money = (amount: number) => formatCurrency(amount, scope.clock.currency);
  return (
    <WidgetFrame
      testId="dashboard-hr-payroll"
      icon={<Banknote />}
      {...look(props)}
      title={t("nav.hrPayroll")}
      subtitle={status.period ? `${dayLabel(status.period.from, locale)} – ${dayLabel(status.period.to, locale)}` : undefined}
      link={{ href: "/hr/payroll", label: t("hr.common.tabs.payRuns") }}
    >
      <div className="flex items-center justify-between gap-3 pb-2" data-testid="dashboard-hr-payroll-run">
        {status.run ? (
          <>
            <Link href={`/hr/payroll/${status.run.id}`} className="font-mono text-sm hover:underline">
              {status.run.number}
            </Link>
            <StatusPill tone={RUN_TONE[status.run.status]}>{t(`hr.payRuns.status.${status.run.status}`)}</StatusPill>
          </>
        ) : (
          <span className="text-sm text-muted-foreground">{t("dashboard.widgets.hrPayroll.noRun")}</span>
        )}
      </div>
      {status.run ? <WidgetFigure label={t("hr.payRuns.net")} value={money(status.run.net)} /> : null}
      <WidgetFigure label={t("hr.payRuns.drafts")} value={count(status.drafts, locale)} />
      {status.inReview > 0 ? <WidgetFigure label={t("hr.payRuns.status.in_review")} value={count(status.inReview, locale)} /> : null}
      <WidgetFigure label={t("hr.payRuns.stillToPay")} value={money(status.stillToPay)} />
      <WidgetFigure label={t("hr.pay.noRate")} value={count(status.noRate, locale)} tone={status.noRate > 0 ? "bad" : undefined} />
    </WidgetFrame>
  );
}

/** Everyone clocked in now, by branch: at work or on a break, since when. */
export async function HrClockedIn(props: HrWidgetProps) {
  const { t, locale, scope } = props;
  const branches = await clockedInNow(scope);
  const people = branches.flatMap((branch) => branch.people);
  const onBreak = people.filter((person) => person.onBreak).length;
  return (
    <WidgetFrame
      testId="dashboard-hr-clocked-in"
      icon={<UserRoundCheck />}
      {...look(props)}
      title={t("dashboard.widgets.hrClockedIn.title")}
      subtitle={people.length ? t("dashboard.widgets.hrClockedIn.counts", { working: count(people.length - onBreak, locale), onBreak: count(onBreak, locale) }) : undefined}
      link={{ href: "/hr/attendance", label: t("dashboard.widgets.hrClockedIn.all") }}
    >
      {people.length === 0 ? (
        <WidgetEmpty icon={<Clock />}>{t("dashboard.widgets.hrClockedIn.empty")}</WidgetEmpty>
      ) : (
        <div className="space-y-4">
          {branches.map((branch) => (
            <section key={branch.locationId} data-testid="dashboard-hr-clocked-in-branch">
              {branches.length > 1 ? <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-[0.06em] text-muted-foreground">{branch.name}</h3> : null}
              <WidgetList>
                {branch.people.slice(0, MAX_PEOPLE).map((person) => (
                  <li key={person.employeeId} className={ROW} data-testid="dashboard-hr-clocked-in-person">
                    <Initials name={person.name} className="size-7" />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{person.name}</span>
                    <StatusPill tone={person.onBreak ? "warning" : "good"} dot>
                      {t(person.onBreak ? "dashboard.widgets.hrClockedIn.onBreak" : "dashboard.widgets.hrClockedIn.since", { time: time(person.since, props, scope.clock.timezone) })}
                    </StatusPill>
                  </li>
                ))}
              </WidgetList>
              {branch.people.length > MAX_PEOPLE ? (
                <p className="mt-1 text-xs text-muted-foreground">{t("dashboard.widgets.hrClockedIn.more", { count: count(branch.people.length - MAX_PEOPLE, locale) })}</p>
              ) : null}
            </section>
          ))}
        </div>
      )}
    </WidgetFrame>
  );
}

/**
 * Today's attendance: whose shift started without them yet, who missed one,
 * who came in late. Beside the HR dashboard's figures, everyone they count as
 * not in yet; the owner's overview names only those a shift is waiting for.
 */
export async function HrToday(props: HrWidgetProps) {
  const { t, locale, scope } = props;
  const board = await todayBoard(scope, { allNotIn: props.focus !== "overview" });
  const groups: Array<{ key: "notIn" | "absent" | "late"; tone: "warning" | "bad" | "info"; people: TodayPerson[] }> = [
    { key: "notIn", tone: "warning", people: board.notIn },
    { key: "absent", tone: "bad", people: board.absent },
    { key: "late", tone: "info", people: board.late },
  ];
  const shown = groups.filter((group) => group.people.length > 0);
  return (
    <WidgetFrame
      testId="dashboard-hr-today"
      icon={<CalendarClock />}
      {...look(props)}
      title={t("dashboard.widgets.hrToday.title")}
      link={{ href: "/reports/hr?report=hr-late-absence&period=today", label: t("dashboard.widgets.hrToday.report") }}
    >
      {shown.length === 0 ? (
        <WidgetClear testId="dashboard-hr-today-clear">{t("dashboard.widgets.hrToday.clear")}</WidgetClear>
      ) : (
        <div className="space-y-4">
          {shown.map((group) => (
            <section key={group.key} data-testid={`dashboard-hr-today-${group.key}`}>
              <h3 className="mb-1.5 flex items-center gap-2 text-sm font-semibold">
                <StatusPill tone={group.tone}>{t(`dashboard.widgets.hrToday.${group.key}`)}</StatusPill>
                <span className="tabular-nums text-muted-foreground">{count(group.people.length, locale)}</span>
              </h3>
              <WidgetList>
                {group.people.slice(0, MAX_PEOPLE).map((person) => (
                  <li key={person.employeeId} className={ROW}>
                    <Initials name={person.name} className="size-7" />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{person.name}</span>
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                      {group.key === "late"
                        ? t("dashboard.widgets.hrToday.lateBy", { minutes: count(person.lateMinutes, locale) })
                        : person.shiftStart
                          ? t("dashboard.widgets.hrToday.shiftAt", { time: time(person.shiftStart, props, scope.clock.timezone) })
                          : ""}
                    </span>
                  </li>
                ))}
              </WidgetList>
            </section>
          ))}
        </div>
      )}
    </WidgetFrame>
  );
}

/** The leave requests waiting for a decision, soonest first. */
export async function HrLeavePending(props: HrWidgetProps) {
  const { t, locale, scope } = props;
  const { total, requests } = await pendingLeave(scope);
  return (
    <WidgetFrame
      testId="dashboard-hr-leave-pending"
      icon={<CalendarDays />}
      {...look(props)}
      title={t("dashboard.widgets.hrLeavePending.title")}
      link={total > 0 ? { href: "/hr/leave", label: t("dashboard.widgets.hrLeavePending.all", { count: count(total, locale) }) } : undefined}
    >
      {requests.length === 0 ? (
        <WidgetEmpty icon={<CalendarDays />}>{t("dashboard.widgets.hrLeavePending.empty")}</WidgetEmpty>
      ) : (
        <WidgetList>
          {requests.map((request) => (
            <li key={request.id} className={ROW} data-testid="dashboard-hr-leave-request">
              <Initials name={request.name} className="size-7" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{request.name}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {t("dashboard.widgets.hrLeavePending.request", {
                    type: request.type,
                    from: dayLabel(request.fromDay, locale),
                    to: dayLabel(request.toDay, locale),
                    days: count(request.days, locale),
                  })}
                </span>
              </span>
            </li>
          ))}
        </WidgetList>
      )}
    </WidgetFrame>
  );
}

/** The till home's "My shift today" (P32): the shift, and whether the person has clocked in. Nothing without either. */
export async function MyShift(props: HrWidgetProps) {
  const { t, locale } = props;
  const mine = await myShiftToday(props.scope.viewer.userId, props.scope.clock.now);
  if (!mine) return null;
  const [first, ...others] = mine.shifts;
  const at = (iso: string) => time(iso, props, mine.timeZone);
  const state = mine.clockedIn
    ? t(mine.clockedIn.onBreak ? "dashboard.widgets.hrMyShift.onBreak" : "dashboard.widgets.hrMyShift.in", { time: at(mine.clockedIn.since) })
    : t("dashboard.widgets.hrMyShift.notIn");
  return (
    <WidgetFrame testId="dashboard-my-shift" icon={<Clock />} title={t("dashboard.widgets.hrMyShift.title")} link={{ href: "/my-work", label: t("dashboard.widgets.hrMyShift.myWork") }}>
      {first ? (
        <div className="space-y-3">
          <p className="text-2xl font-semibold tabular-nums tracking-tight" data-testid="dashboard-my-shift-time">
            {t("dashboard.widgets.hrMyShift.time", { from: at(first.startsAt), to: at(first.endsAt) })}
          </p>
          {first.branch ? <p className="-mt-2 text-sm text-muted-foreground">{first.branch}</p> : null}
          {others.length > 0 ? <p className="text-xs text-muted-foreground">{t("dashboard.widgets.hrMyShift.more", { count: count(others.length, locale) })}</p> : null}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <StatusPill tone={mine.clockedIn ? (mine.clockedIn.onBreak ? "warning" : "good") : "bad"} dot>
              {state}
            </StatusPill>
            {mine.clockedIn ? null : <RowAction href="/pos">{t("dashboard.widgets.hrMyShift.clock")}</RowAction>}
          </div>
        </div>
      ) : (
        <p className="text-sm" data-testid="dashboard-my-shift-none">
          {t("dashboard.widgets.hrMyShift.noShift", { time: at(mine.clockedIn!.since) })}
        </p>
      )}
    </WidgetFrame>
  );
}

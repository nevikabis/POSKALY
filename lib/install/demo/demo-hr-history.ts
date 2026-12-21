import "server-only";

import { randomInt } from "node:crypto";
import { inArray } from "drizzle-orm";
import { ALL_PERMISSIONS } from "@/config/permissions.config";
import type { AccountingActor } from "@/lib/accounting/accounting-actor";
import { systemAccount } from "@/lib/accounting/accounts";
import { scopeOf } from "@/lib/access/scope";
import type { AuditContext } from "@/lib/audit";
import { addDays } from "@/lib/dates/business-time";
import { giveAdvance } from "@/lib/hr/advances";
import { clearEmployeeClockPin, setEmployeeClockPin } from "@/lib/hr/clock-pin";
import { createDepartment } from "@/lib/hr/departments";
import { ensureEmployeesForAllUsers } from "@/lib/hr/employee-core";
import { createEmployee, loadVisibleEmployee, updateEmployee } from "@/lib/hr/employees";
import type { HrActor } from "@/lib/hr/hr-actor";
import { instantAtMinute, weekDayOf, weekStart } from "@/lib/hr/hr-time";
import { createHoliday } from "@/lib/hr/holidays";
import { createLeaveRequest } from "@/lib/hr/leave-requests";
import { createLeaveType } from "@/lib/hr/leave-types";
import { payPayRun } from "@/lib/hr/pay-run-payments";
import { addPayItem, setPayRate } from "@/lib/hr/pay-rates";
import { approvePayRun, createPayRun } from "@/lib/hr/pay-runs";
import { createShift, publishWeek } from "@/lib/hr/roster";
import { createShiftTemplate } from "@/lib/hr/shift-templates";
import { recordClockEvent } from "@/lib/hr/time-clock";
import type { ClockAction } from "@/lib/hr/time-clock-rules";
import { approveTimesheets } from "@/lib/hr/timesheets";
import { clearPosPinFor, posPinProblem, setOwnClockPin } from "@/lib/pos/operator";
import { getDb } from "@/lib/pg/client";
import { employees } from "@/lib/pg/schema";
import { demoHr, DEMO_HR_SETTINGS, type DemoHrPerson } from "@/lib/install/demo/demo-hr";
import { writeDemoHr2, writeDemoHr2Setup, type DemoHr2Context, type DemoHr2Summary } from "@/lib/install/demo/demo-hr2-history";
import { DEMO_IDS, type DemoShop } from "@/lib/install/demo/demo-shop";
import { setClockTo } from "@/lib/install/demo/virtual-clock";

/**
 * The demo's HR, written through the HR services on the seed's settable
 * clock (virtual-clock.ts), after the trading days (demo-history.ts):
 *
 * - the HR files: the seven logins' (made as the app makes them, then given
 *   a department, a start date and their days) and three people without a
 *   login; their pay rates, allowances and provident fund;
 * - the roster: every week the history covers and next week, published the
 *   Thursday before (or the evening before the first day);
 * - the clock: each rostered day clocked in and out at the till, with a
 *   break, some arrivals late, an evening worked over, one absence, one clock
 *   out forgotten and one clock in taken while the till was offline (not
 *   confirmed yet);
 * - leave: three types, an approved request in the past, a pending one next
 *   week; two holidays ahead;
 * - pay: an advance taken back a part each pay run, last month's pay run
 *   approved and paid from the bank, this month's worked out as a draft;
 * - HRM2's examples (demo-hr2-history.ts): the "Sample" tax year and a
 *   tiffin allowance before the pay runs, a festival bonus run, two expense
 *   claims, an open shift, a candidate and a training after them.
 *
 * The people clocked in get a random PIN for the while it takes and lose it
 * after, so the demo holds no PIN (the seed's audit checks it).
 *
 * Deterministic but for today: the same seeded choices on every run.
 */

export interface DemoHrOptions {
  /** The business days the history covers, oldest first, today last. */
  days: readonly string[];
  /** The latest instant anything may be written at (a little before the real now). */
  stopAt: number;
}

export interface DemoHrSummary extends DemoHr2Summary {
  employees: number;
  shifts: number;
  clockEvents: number;
  leaveRequests: number;
  payRuns: number;
  advances: number;
}

/** A small seeded random (mulberry32), apart from the trading history's own. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface ClockEvent {
  when: number;
  person: string;
  action: ClockAction;
  /** A clock in the till took offline: it happened at `when`, the till sent it at `syncAt`. */
  syncAt?: number;
}

export async function writeDemoHr(shop: DemoShop, options: DemoHrOptions): Promise<DemoHrSummary> {
  const hr = demoHr();
  const tz = shop.business.timezone;
  const days = options.days;
  const n = days.length;
  const firstDay = days[0]!;
  const today = days[n - 1]!;
  const random = seeded(0x4852_d3a0);
  const at = (day: string, minute: number) => instantAtMinute(day, minute, tz).getTime();
  /** Move the clock there, never past the stop. */
  const moveTo = (when: number) => setClockTo(Math.min(when, options.stopAt));
  const key = (...parts: Array<string | number>) => `demo-hr-${parts.join("-")}`.slice(0, 64);
  const summary: DemoHrSummary = { employees: 0, shifts: 0, clockEvents: 0, leaveRequests: 0, payRuns: 0, advances: 0, taxYears: 0, bonusRuns: 0, claims: 0, openShifts: 0, candidates: 0 };

  const owner = shop.users.find((user) => user.isOwner)!;
  const audit: AuditContext = { userId: owner._id, userEmail: owner.email, userRole: "owner" };
  const scope = scopeOf({ isOwner: true, locationIds: [], registerIds: [] });
  const hrActor: HrActor = { id: owner._id, name: owner.name, isOwner: true, permissions: ALL_PERMISSIONS, locationIds: [], registerIds: [], scope, audit };
  const books: AccountingActor = { userId: owner._id, name: owner.name, scope, permissions: ALL_PERMISSIONS, audit };
  const roster = { id: owner._id, name: owner.name, isOwner: true, locationIds: [] as string[], registerIds: [] as string[], permissions: ALL_PERMISSIONS };
  const staffActor = { id: owner._id, isOwner: true, permissions: ALL_PERMISSIONS, scope };
  const userOf = new Map(shop.users.map((user) => [user.key, user]));

  // ---- The HR files, set up the evening before the first day ---------------
  moveTo(at(addDays(firstDay, -1), 17 * 60));
  await ensureEmployeesForAllUsers();
  const departmentIds = new Map<string, string>();
  for (const department of hr.departments) departmentIds.set(department.key, (await createDepartment(hrActor, { name: department.name })).id);
  const fileOf = new Map<string, string>();
  const loginFiles = await getDb()
    .select({ _id: employees._id, userId: employees.userId })
    .from(employees)
    .where(inArray(employees.userId, shop.users.map((user) => user._id)));
  const hireDateOf = (person: DemoHrPerson) => addDays(firstDay, -person.hiredDaysBefore);
  for (const person of hr.people) {
    const work = {
      departmentId: departmentIds.get(person.department)!,
      homeLocationId: person.homeLocationId,
      otherLocationIds: person.otherLocationIds,
      employmentType: person.employmentType,
      hireDate: hireDateOf(person),
      workDays: person.workDays,
      overtimeEligible: person.overtimeEligible,
    };
    if (person.userKey) {
      const user = userOf.get(person.userKey)!;
      const id = loginFiles.find((row) => row.userId === user._id)?._id;
      if (!id) throw new Error(`${user.name} has no HR file`);
      const record = await loadVisibleEmployee(hrActor, id);
      await updateEmployee(hrActor, id, { version: record.version, ...work });
      fileOf.set(person.key, id);
    } else {
      const created = await createEmployee(hrActor, { name: person.name!, jobTitle: person.jobTitle, phone: person.phone, ...work });
      fileOf.set(person.key, created.id);
    }
    summary.employees += 1;
  }
  for (const person of hr.people) {
    if (!person.pay) continue;
    const employeeId = fileOf.get(person.key)!;
    await setPayRate(employeeId, { effectiveFrom: hireDateOf(person), payType: person.pay.payType, amount: person.pay.amount }, books);
    for (const item of person.items) await addPayItem(employeeId, { ...item, effectiveFrom: hireDateOf(person) }, books);
  }

  const leaveTypeIds = new Map<string, string>();
  for (const { key: typeKey, ...type } of hr.leaveTypes) leaveTypeIds.set(typeKey, (await createLeaveType({ ...type, allowNegative: false }, books)).id);
  const holidayDays = new Map<string, Set<string>>([[DEMO_IDS.main, new Set()], [DEMO_IDS.mall, new Set()]]);
  for (const holiday of hr.holidays) {
    const day = addDays(today, holiday.inDays);
    await createHoliday({ day, name: holiday.name, locationId: holiday.locationId, paid: holiday.paid }, books);
    for (const [locationId, set] of holidayDays) if (holiday.locationId === null || holiday.locationId === locationId) set.add(day);
  }
  const templateOf = new Map<string, { id: string; startMinute: number; endMinute: number; breakMinutes: number }>();
  for (const { key: shiftKey, ...shift } of hr.shifts) {
    const created = await createShiftTemplate(shift);
    templateOf.set(shiftKey, { id: created._id, startMinute: shift.startMinute, endMinute: shift.endMinute, breakMinutes: shift.breakMinutes });
  }

  // ---- Leave: two days taken in the past, two asked for next week ----------
  const rostered = hr.people.filter((person) => person.shift);
  const worksOn = (person: DemoHrPerson, day: string) => person.workDays.includes(weekDayOf(day)) && !holidayDays.get(person.homeLocationId)!.has(day);
  const onLeave = new Map<string, Set<string>>();
  const leaveDays = (person: DemoHrPerson, from: string, count: number) => {
    const picked: string[] = [];
    for (let day = from; picked.length < count; day = addDays(day, 1)) if (worksOn(person, day)) picked.push(day);
    return picked;
  };
  const sumi = hr.people.find((person) => person.key === "stockKeeper")!;
  const taken = leaveDays(sumi, days[Math.floor((n - 1) * 0.55)]!, 2);
  if (taken[taken.length - 1]! < today) {
    moveTo(at(addDays(taken[0]!, -3) < firstDay ? firstDay : addDays(taken[0]!, -3), 11 * 60));
    await createLeaveRequest(
      { employeeId: fileOf.get(sumi.key)!, leaveTypeId: leaveTypeIds.get("annual")!, fromDay: taken[0]!, toDay: taken[taken.length - 1]!, startsHalf: false, endsHalf: false, reason: "Family wedding", approve: true, requestKey: key("leave", "taken") },
      books,
    );
    onLeave.set(sumi.key, new Set(taken));
    summary.leaveRequests += 1;
  }

  // ---- The roster: each week the history covers, and next week -------------
  const weekOne = weekStart(firstDay, DEMO_HR_SETTINGS.weekStartsOn);
  const lastWeek = addDays(weekStart(today, DEMO_HR_SETTINGS.weekStartsOn), 7);
  const shiftDays = new Map<string, Set<string>>();
  for (let week = weekOne; week <= lastWeek; week = addDays(week, 7)) {
    // Published on the Thursday before; the first week the evening before trading starts.
    moveTo(Math.max(at(addDays(week, -2), 16 * 60), at(addDays(firstDay, -1), 17 * 60 + 30)));
    const branches = new Set<string>();
    for (const person of rostered) {
      const template = templateOf.get(person.shift!)!;
      for (let index = 0; index < 7; index += 1) {
        const day = addDays(week, index);
        if (day < firstDay || day < hireDateOf(person) || !worksOn(person, day) || onLeave.get(person.key)?.has(day)) continue;
        await createShift(roster, {
          locationId: person.homeLocationId,
          employeeId: fileOf.get(person.key)!,
          day,
          startMinute: template.startMinute,
          endMinute: template.endMinute,
          breakMinutes: template.breakMinutes,
          templateId: template.id,
        });
        if (!shiftDays.has(person.key)) shiftDays.set(person.key, new Set());
        shiftDays.get(person.key)!.add(day);
        branches.add(person.homeLocationId);
        summary.shifts += 1;
      }
    }
    for (const locationId of branches) await publishWeek(roster, { locationId, day: week });
  }

  // ---- Next week's leave, waiting for the manager ---------------------------
  const nadia = hr.people.find((person) => person.key === "mallCashier")!;
  const asked = leaveDays(nadia, addDays(weekStart(today, DEMO_HR_SETTINGS.weekStartsOn), 9), 2);
  moveTo(at(today, 9 * 60));
  await createLeaveRequest(
    { employeeId: fileOf.get(nadia.key)!, leaveTypeId: leaveTypeIds.get("annual")!, fromDay: asked[0]!, toDay: asked[asked.length - 1]!, startsHalf: false, endsHalf: false, reason: "Visiting my parents", requestKey: key("leave", "asked") },
    books,
  );
  summary.leaveRequests += 1;

  // ---- The clock -----------------------------------------------------------
  const events: ClockEvent[] = [];
  const pastDays = days.filter((day) => day <= today);
  /** One of someone's rostered days before today, counted back from the latest (1 = the latest). */
  const rosteredBefore = (personKey: string, back: number) => {
    const list = [...(shiftDays.get(personKey) ?? [])].filter((day) => day >= firstDay && day < today).sort();
    return list[Math.max(0, list.length - back)] ?? null;
  };
  const absentDay = rosteredBefore("guard", 6);
  const forgotDay = rosteredBefore("packer", 4);
  const offlineDay = rosteredBefore(nadia.key, 1);
  for (const person of rostered) {
    const template = templateOf.get(person.shift!)!;
    for (const day of pastDays) {
      if (!shiftDays.get(person.key)?.has(day)) continue;
      if (person.key === "guard" && day === absentDay) continue;
      const late = random() < 0.1 ? 8 + Math.floor(random() * 25) : -Math.floor(random() * 12);
      const inAt = at(day, template.startMinute + late);
      const breakAt = at(day, template.startMinute + 210 + Math.floor(random() * 30));
      const backAt = breakAt + (28 + Math.floor(random() * 8)) * 60_000;
      const over = person.overtimeEligible && random() < 0.2 ? 45 + Math.floor(random() * 30) : Math.floor(random() * 10);
      const outAt = at(day, template.endMinute + over);
      const offline = person.key === nadia.key && day === offlineDay;
      events.push({ when: inAt, person: person.key, action: "clock_in", ...(offline ? { syncAt: inAt + 25 * 60_000 } : {}) });
      events.push({ when: breakAt, person: person.key, action: "break_start" });
      events.push({ when: backAt, person: person.key, action: "break_end" });
      if (!(person.key === "packer" && day === forgotDay)) events.push({ when: outAt, person: person.key, action: "clock_out" });
    }
  }
  events.sort((a, b) => (a.syncAt ?? a.when) - (b.syncAt ?? b.when));

  // A PIN for each person while their clock events go in, gone again after.
  const pins = new Map<string, string>();
  for (const person of rostered) {
    let pin = "";
    while (!pin || posPinProblem(pin)) pin = String(randomInt(100_000, 1_000_000));
    pins.set(person.key, pin);
    if (person.userKey) await setOwnClockPin(userOf.get(person.userKey)!._id, pin);
    else await setEmployeeClockPin(fileOf.get(person.key)!, pin, scope);
  }
  const tillAt = new Map([
    [DEMO_IDS.main, { registerId: DEMO_IDS.registers.r1, actor: userOf.get("cashier")! }],
    [DEMO_IDS.mall, { registerId: DEMO_IDS.registers.k1, actor: userOf.get("mallCashier")! }],
  ]);
  const personOf = new Map(hr.people.map((person) => [person.key, person]));
  try {
    for (const event of events) {
      const sentAt = event.syncAt ?? event.when;
      if (sentAt > options.stopAt) continue;
      const person = personOf.get(event.person)!;
      const till = tillAt.get(person.homeLocationId)!;
      setClockTo(sentAt);
      await recordClockEvent({
        employeeId: fileOf.get(person.key)!,
        action: event.action,
        registerId: till.registerId,
        locationId: person.homeLocationId,
        actor: { id: till.actor._id, name: till.actor.name },
        clientRequestId: key("clock", person.key, event.when),
        ...(event.syncAt ? { offlineAt: new Date(event.when) } : { pin: pins.get(person.key)! }),
      });
      summary.clockEvents += 1;
    }
  } finally {
    for (const person of rostered) {
      if (person.userKey) await clearPosPinFor(staffActor, userOf.get(person.userKey)!._id);
      else await clearEmployeeClockPin(fileOf.get(person.key)!, scope);
    }
  }

  // ---- HRM2 before pay: the "Sample" tax year and the tiffin allowance -----
  const hr2: DemoHr2Context = { shop, today, fileOf, departmentIds, hrActor, books, key };
  Object.assign(summary, await writeDemoHr2Setup(hr2));

  // ---- Pay ---------------------------------------------------------------
  const monthStart = `${today.slice(0, 7)}-01`;
  const lastMonthEnd = addDays(monthStart, -1);
  const lastMonthStart = `${lastMonthEnd.slice(0, 7)}-01`;
  const bank = await systemAccount("bank");
  const cashier = hr.people.find((person) => person.key === "cashier")!;

  // An advance, ten days before last month ended: 1,000 back from each pay.
  const advanceDay = addDays(lastMonthEnd, -9);
  moveTo(at(advanceDay, 15 * 60));
  await giveAdvance(
    { employeeId: fileOf.get(cashier.key)!, amount: 3_000, day: advanceDay, accountId: bank.id, recovery: "per_run", perRunAmount: 1_000, note: "Help with a hospital bill", requestKey: key("advance") },
    books,
  );
  summary.advances += 1;

  // Last month: the hours approved, the pay run worked out, approved on the 1st, paid on the 2nd.
  moveTo(at(lastMonthEnd, 18 * 60));
  await approveTimesheets({ id: owner._id, name: owner.name, scope, audit }, { from: lastMonthStart, to: lastMonthEnd });
  const payDay = addDays(monthStart, 1) <= today ? addDays(monthStart, 1) : today;
  moveTo(at(lastMonthEnd, 18 * 60 + 30));
  const lastMonth = await createPayRun({ frequency: "monthly", day: lastMonthEnd, payDay, requestKey: key("payrun", lastMonthStart) }, books);
  moveTo(at(monthStart, 9 * 60 + 30));
  const approved = await approvePayRun(lastMonth.id, { version: lastMonth.version }, books);
  moveTo(at(payDay, 11 * 60));
  await payPayRun(approved.id, { accountId: bank.id, day: payDay, reference: "Salary transfer", requestKey: key("pay", lastMonthStart) }, books);
  summary.payRuns += 1;

  // This month, so far: a draft.
  moveTo(options.stopAt);
  await createPayRun({ frequency: "monthly", day: today, requestKey: key("payrun", monthStart) }, books);
  summary.payRuns += 1;

  // ---- HRM2 after pay: a bonus run, claims, an open shift, a candidate -----
  Object.assign(summary, await writeDemoHr2(hr2));

  return summary;
}

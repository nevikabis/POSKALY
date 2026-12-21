"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale } from "next-intl";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { Plus } from "@/components/icons/i/plus";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { Scheduler, type SchedulerColumn, type SchedulerEvent, type SchedulerSlot, type SchedulerView } from "@/components/patterns/scheduler";
import { describeApiError } from "@/lib/api/client";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { getCalendar, listBranches, listRequests, listResources, listStaff, rescheduleAppointment, type Appointment, type Resource, type StaffSetup } from "./appointments-client";
import { AppointmentDrawer, type DrawerMode } from "./appointment-drawer";
import { addDays, dayLabelOfDay, dayOf, fromLocal, num, todayIn, toLocal, useSay } from "./format";
import { APPOINTMENT_STATES } from "./states";
import { WaitlistModal } from "./waitlist-modal";
import { PageShell } from "@/components/common/page-shell";

type Colour = SchedulerEvent["colour"];
const COLOURS: Colour[] = ["cyan", "blue", "violet", "green", "amber", "pink", "lime", "red"];
const colourOf = (key: string): Colour => {
  let hash = 0;
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return COLOURS[hash % COLOURS.length]!;
};
const styleOf = (status: Appointment["status"]): SchedulerEvent["style"] => (status === "requested" ? "requested" : status === "in_progress" ? "in_progress" : status === "completed" ? "completed" : status === "cancelled" ? "cancelled" : status === "no_show" ? "no_show" : "default");

/**
 * SV6 Calendar: run the day, every appointment by staff or resource; create, move, check in. A full-height page around K1
 * `Scheduler`. Views: Staff (default with 2 or more bookable people), Resources, Day and Week (one person). The header's one line
 * is the key figure ("24 appointments · Br 18,400.00 expected"). A block opens SV7; "More options" and drag-create open SV7 in
 * create mode with the time filled; a drag asks the server and a refusal snaps back with its reason. Without
 * `appointments.book` the scheduler is read-only; the server already narrows a person without `appointments.manage` to their own.
 */
export function CalendarPage({ zone, canBook, canManage, canRecord = false, canPackages }: { zone: string; canBook: boolean; canManage: boolean; canRecord?: boolean; canPackages?: boolean }) {
  const say = useSay();
  const locale = useLocale();
  const fp = useCurrencyFormatter();
  const [branches, setBranches] = useState<Array<{ id: string; name: string }>>([]);
  const [locationId, setLocationId] = useState("");
  const [view, setView] = useState<SchedulerView>("staff");
  const [date, setDate] = useState(() => todayIn(zone));
  const [staff, setStaff] = useState<StaffSetup[] | null>(null);
  const [resources, setResources] = useState<Resource[]>([]);
  const [personId, setPersonId] = useState("");
  const [data, setData] = useState<{ appointments: Appointment[]; count: number; expected: string } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [openRequests, setOpenRequests] = useState(0);
  const [drawer, setDrawer] = useState<DrawerMode>(null);
  const [waitlist, setWaitlist] = useState<{ productId: string; day: string } | null>(null);
  const [now, setNow] = useState(() => toLocal(new Date(), zone));
  const viewSet = useRef(false);

  useEffect(() => {
    listBranches().then((rows) => { setBranches(rows); setLocationId((current) => current || rows[0]?.id || ""); }).catch(() => setBranches([]));
    const timer = setInterval(() => setNow(toLocal(new Date(), zone)), 60_000);
    return () => clearInterval(timer);
  }, [zone]);
  useEffect(() => {
    if (!locationId) return;
    listStaff({ locationId }).then((answer) => {
      const bookable = answer.items.filter((person) => person.isBookable);
      setStaff(bookable);
      setPersonId((current) => current || bookable[0]?.employeeId || "");
      if (!viewSet.current) {
        viewSet.current = true;
        setView(bookable.length >= 2 ? "staff" : "day");
      }
    }).catch(() => setStaff([]));
    listResources({ locationId }).then((answer) => setResources(answer.items.filter((row) => row.isBookable))).catch(() => setResources([]));
    if (canManage) listRequests("open").then((answer) => setOpenRequests(answer.items.length)).catch(() => setOpenRequests(0));
  }, [locationId, canManage]);

  // The Create menu's "Appointment" opens `/appointments?new=1`; N is the page's key (SV6 Keyboard).
  useEffect(() => {
    if (!canBook || !locationId) return;
    if (new URLSearchParams(window.location.search).get("new") === "1") setDrawer((current) => current ?? { kind: "create", locationId });
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.key.toLowerCase() === "n" && !event.metaKey && !event.ctrlKey && !event.altKey && !(target && /^(input|textarea|select)$/i.test(target.tagName)) && !target?.isContentEditable) setDrawer((current) => current ?? { kind: "create", locationId });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canBook, locationId]);

  const span = view === "week" ? 7 : 1;
  const load = useCallback(() => {
    if (!locationId) return;
    setFailed(null);
    getCalendar({ locationId, from: fromLocal(`${date}T00:00`, zone), to: fromLocal(`${addDays(date, span)}T00:00`, zone), ...((view === "day" || view === "week") && personId ? { employeeId: personId } : {}) })
      .then(setData)
      .catch((caught) => setFailed(describeApiError(caught, say("calendar.loadFailed", "Could not load the calendar"))));
  }, [locationId, date, span, view, personId, zone, say]);
  useEffect(() => load(), [load]);

  const byItem = useMemo(() => {
    const map = new Map<string, { appointment: Appointment; item: Appointment["items"][number] }>();
    for (const appointment of data?.appointments ?? []) for (const item of appointment.items) map.set(item.id, { appointment, item });
    return map;
  }, [data]);

  const columns: SchedulerColumn[] = useMemo(() => {
    if (view === "staff") return (staff ?? []).map((person) => ({ id: person.employeeId, title: person.name }));
    if (view === "resources") return resources.map((row) => ({ id: row.id, title: row.name, capacity: `${row.capacity}` }));
    return Array.from({ length: span }, (_, index) => ({ id: addDays(date, index), title: dayLabelOfDay(addDays(date, index), locale) }));
  }, [view, staff, resources, span, date, locale]);

  const events: SchedulerEvent[] = useMemo(
    () =>
      [...byItem.values()].flatMap(({ appointment, item }) => {
        const columnId = view === "staff" ? item.employeeId : view === "resources" ? item.resourceId : dayOf(item.startsAt, zone);
        if (!columnId) return [];
        return [{
          id: item.id,
          columnId,
          start: toLocal(item.startsAt, zone),
          end: toLocal(item.endsAt, zone),
          title: item.name,
          subtitle: appointment.customerName,
          colour: colourOf(item.productId),
          status: APPOINTMENT_STATES[appointment.status]!,
          style: styleOf(appointment.status),
          unpaid: appointment.deposit?.status === "due",
        }];
      }),
    [byItem, view, zone],
  );

  const onMove = async (id: string, to: SchedulerSlot) => {
    const found = byItem.get(id);
    if (!found) return;
    const delta = new Date(fromLocal(to.start, zone)).getTime() - new Date(found.item.startsAt).getTime();
    const startsAt = new Date(new Date(found.appointment.startsAt).getTime() + delta).toISOString();
    const employeeId = view === "staff" && to.columnId !== found.item.employeeId ? to.columnId : undefined;
    try {
      await rescheduleAppointment(found.appointment.id, { startsAt, ...(employeeId ? { employeeId } : {}), notify: true, expectedVersion: found.appointment.version });
      toast.success(say("calendar.moved", "Moved to {time}", { time: to.start.split("T")[1] ?? "" }));
      load();
    } catch (caught) {
      toast.error(describeApiError(caught, say("calendar.moveRefused", "That time is not free")));
      throw caught;
    }
  };

  const onRangeChange = (direction: -1 | 1 | "today") => setDate((current) => (direction === "today" ? todayIn(zone) : addDays(current, direction * (view === "week" ? 7 : 1))));
  const depositsDue = (data?.appointments ?? []).filter((appointment) => appointment.deposit?.status === "due" && appointment.status !== "cancelled").length;

  const nobody = staff !== null && staff.length === 0 && view !== "resources";
  const label = view === "week" ? `${dayLabelOfDay(date, locale)} – ${dayLabelOfDay(addDays(date, 6), locale)}` : dayLabelOfDay(date, locale);

  const leftPanel = (
    <div className="space-y-5 p-4">
      <DateField value={date} onChange={(value) => value && setDate(value)} />
      <section aria-labelledby="needs-attention" className="space-y-2">
        <h2 id="needs-attention" className="text-small font-semibold text-ink">{say("calendar.needsAttention", "Needs attention")}</h2>
        {openRequests + depositsDue === 0 ? <p className="text-small text-ink-3">{say("calendar.allCaughtUp", "You are all caught up.")}</p> : (
          <ul className="space-y-1 text-small text-ink-2">
            {openRequests > 0 ? <li><Link className="underline-offset-4 hover:underline" href="/appointments/requests">{say("calendar.openRequests", "{n} open requests", { n: openRequests })}</Link></li> : null}
            {depositsDue > 0 ? <li>{say("calendar.depositsDue", "{n} deposits due", { n: depositsDue })}</li> : null}
          </ul>
        )}
      </section>
    </div>
  );

  return (
    <PageShell className="flex h-[calc(100dvh-8.5rem)] flex-col gap-4 space-y-0" data-testid="appointments-calendar">
      <PageHeader
        title={say("calendar.title", "Calendar")}
        description={data ? say("calendar.figure", "{n} appointments · {amount} expected", { n: data.count, amount: fp(num(data.expected)) }) : undefined}
        actions={undefined /* BT port: change requests are not ported */}
        primary={canBook ? <Button onClick={() => setDrawer({ kind: "create", locationId })} data-testid="appointment-new"><Plus className="me-1.5 size-4" aria-hidden />{say("calendar.new", "New appointment")}</Button> : undefined}
      />
      <div className="flex flex-wrap items-center gap-2">
        {branches.length > 1 ? <NativeSelect className="w-48" aria-label={say("calendar.branch", "Branch")} value={locationId} onChange={(event) => setLocationId(event.target.value)}>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</NativeSelect> : null}
        {(view === "day" || view === "week") && (staff?.length ?? 0) > 1 ? <NativeSelect className="w-48" aria-label={say("calendar.person", "Person")} value={personId} onChange={(event) => setPersonId(event.target.value)}>{staff!.map((person) => <option key={person.employeeId} value={person.employeeId}>{person.name}</option>)}</NativeSelect> : null}
      </div>
      <div className="min-h-0 flex-1">
        {nobody ? (
          <EmptyState kind="empty" icon={<CalendarClock />} title={say("calendar.nobody", "No one can be booked yet")} description={say("calendar.nobodyHelp", "Choose who does which service, then appointments can start.")} primary={<Button asChild><Link href="/appointments/staff">{say("calendar.setupStaff", "Set up staff")}</Link></Button>} />
        ) : (
          <Scheduler
            view={view}
            onViewChange={setView}
            date={date}
            rangeLabel={label}
            now={now}
            columns={columns}
            events={events}
            onMove={canBook ? onMove : undefined}
            onCreate={canBook ? (slot) => setDrawer({ kind: "create", locationId, startsAt: fromLocal(slot.start, zone), employeeId: view === "staff" ? slot.columnId : null }) : undefined}
            onOpen={(event) => { const found = byItem.get(event.id); if (found) setDrawer({ kind: "view", id: found.appointment.id }); }}
            onRangeChange={onRangeChange}
            leftPanel={leftPanel}
            readOnly={!canBook}
            state={failed ? "error" : data === null || staff === null ? "loading" : "ready"}
            onRetry={load}
            slotMinutes={15}
          />
        )}
        {failed ? <p role="alert" className="mt-2 flex items-center gap-2 text-small text-status-danger-ink"><CircleAlert className="size-4" aria-hidden />{failed}</p> : null}
      </div>

      <AppointmentDrawer mode={drawer} zone={zone} locationId={locationId} canBook={canBook} canManage={canManage} canRecord={canRecord} canPackages={canPackages} onClose={() => setDrawer(null)} onChanged={load} onWaitlist={(seed) => setWaitlist(seed)} />
      {waitlist ? <WaitlistModal locationId={locationId} productId={waitlist.productId} day={waitlist.day} onClose={() => setWaitlist(null)} /> : null}
    </PageShell>
  );
}

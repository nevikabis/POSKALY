"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale } from "next-intl";
import { useRouter } from "@/hooks/use-locale-navigation";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Plus } from "@/components/icons/i/plus";
import { Search } from "@/components/icons/i/search";
import { X } from "@/components/icons/i/x";
import { PersonAvatar } from "@/components/ui/avatar";
import { Button, PlainButton } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { StatusMark } from "@/components/patterns/status-mark";
import { describeApiError } from "@/lib/api/client";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import Link from "@/components/language/link";
import {
  cancelAppointment, cancelPreview, completeAppointment, createAppointment, customerPackages, getAppointment, getSlots, listServiceProducts, listStaff, makeDepositLink, newKey, quoteConsultation, rescheduleAppointment, saveNotes, searchCustomers, slotItems, stepAppointment,
  type Appointment, type ConsultationQuote, type Slot, type StaffSetup, type VisitKind,
} from "./appointments-client";
import { addDays, dayLabelOfDay, dayOf, durationLabel, fromLocal, num, rangeLabel, todayIn, toLocal, useSay, type Say } from "./format";
import { SlotChips } from "./slot-chips";
import { APPOINTMENT_STATES, APPOINTMENT_STATE_WORDS, DEPOSIT_STATES, DEPOSIT_STATE_WORDS } from "./states";
import { stashAppointmentCart, tillPathFor } from "./till-handoff";
import { openVisitForAppointment } from "../clinic/clinic-client";
import { PatientAlert, usePatientCard } from "../clinic/patient-alert";
import { useShell } from "@/components/shell/shell-provider";

/**
 * A dialog opened from the drawer stacks above the sheet (its overlay is z-80, its panel z-90), as the popovers and selects
 * sit at z-110; else the sheet's overlay covers the dialog and takes its clicks.
 */
const ABOVE_SHEET = "z-[110]";

/** How far ahead "Try <day>" looks for a day with a free time. */
const LOOK_AHEAD_DAYS = 14;

export type DrawerMode = { kind: "view"; id: string } | { kind: "create"; startsAt?: string; employeeId?: string | null; locationId: string; customerId?: string | null } | null;

interface DrawerProps {
  mode: DrawerMode;
  zone: string;
  locationId: string;
  canBook: boolean;
  canManage: boolean;
  /** BT T3 Clinic (D-756): may open the visit's clinical record (a clinic, with the nurse's or the doctor's key). */
  canRecord?: boolean;
  /** CLN-A (D-941): may read the customer's packages (`memberships.view` or `.sell`); false skips the call (it would be 403). */
  canPackages?: boolean;
  onClose: () => void;
  /** Something changed: the calendar or the list reloads. */
  onChanged: () => void;
  /** SV7 "Add to waiting list" opens the page's own modal. */
  onWaitlist?: (seed: { productId: string; day: string }) => void;
}

/**
 * SV7 Appointment drawer: make an appointment and act on it without leaving the calendar or the list. `Sheet` 640 (a page on a
 * phone). View: status, customer, when, items, money rows (deposit, package SV28, to pay), notes, and one Primary by status.
 * Create and edit: customer, service rows, date and free-time chips, the live check, repeat, deposit link, note.
 */
export function AppointmentDrawer(props: DrawerProps) {
  const say = useSay();
  const open = props.mode !== null;
  return (
    <Sheet open={open} onOpenChange={(next) => !next && props.onClose()}>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto p-0 sm:max-w-[640px]" data-testid="appointment-drawer">
        <SheetTitle className="sr-only">{props.mode?.kind === "create" ? say("drawer.new", "New appointment") : say("drawer.title", "Appointment")}</SheetTitle>
        <SheetDescription className="sr-only">{say("drawer.help", "Book, change or close an appointment.")}</SheetDescription>
        {props.mode?.kind === "view" ? <ViewPane {...props} id={props.mode.id} /> : null}
        {props.mode?.kind === "create" ? <CreatePane {...props} seed={props.mode} /> : null}
      </SheetContent>
    </Sheet>
  );
}

// ── View ────────────────────────────────────────────────────────────────────────────────────────
function ViewPane({ id, zone, canBook, canManage, canRecord, canPackages, onClose, onChanged }: DrawerProps & { id: string }) {
  const say = useSay();
  const locale = useLocale();
  const router = useRouter();
  const fp = useCurrencyFormatter();
  const [appointment, setAppointment] = useState<Appointment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [moving, setMoving] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [staffNote, setStaffNote] = useState("");
  const [packages, setPackages] = useState<Record<string, { holdingId: string; planName: string; left: number }>>({});
  const [usePackage, setUsePackage] = useState<Record<string, boolean>>({});
  // Clinic port C (posmic CLN-C, D-943): in a clinic (feature `clinic.records`), the patient's allergies, conditions, age and sex under their name.
  const isClinic = useShell()?.features?.includes("clinic.records") === true;
  const patient = usePatientCard(isClinic ? appointment?.customerId : null);

  const load = useCallback(() => {
    setError(null);
    getAppointment(id)
      .then((row) => {
        setAppointment(row);
        setStaffNote(row.staffNote ?? "");
      })
      .catch((caught) => setError(describeApiError(caught, say("drawer.loadFailed", "Could not load this appointment"))));
  }, [id, say]);
  useEffect(() => {
    setAppointment(null);
    load();
  }, [load]);

  // SV28: a package that covers a service of this appointment.
  useEffect(() => {
    if (!appointment || appointment.status === "cancelled" || appointment.status === "completed") return;
    // CLN-A (D-941): a nurse or doctor holds no package key: no call, no package row.
    if (canPackages === false) return;
    let live = true;
    (async () => {
      const found: typeof packages = {};
      for (const item of appointment.items) {
        try {
          const answer = await customerPackages(appointment.customerId, item.productId);
          const hit = answer.holdings.find((holding) => holding.coversItem && (!holding.endsOn || holding.endsOn >= dayOf(appointment.startsAt, zone)));
          if (hit) found[item.id] = { holdingId: hit.id, planName: hit.planName, left: hit.left };
        } catch {
          /* the memberships plan feature may be off: no package row */
        }
      }
      if (live) {
        setPackages(found);
        setUsePackage(Object.fromEntries(Object.entries(found).map(([itemId, value]) => [itemId, value.left > 0])));
      }
    })();
    return () => {
      live = false;
    };
  }, [appointment, zone, canPackages]);

  const run = async (action: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await action();
      if (done) toast.success(done);
      onChanged();
      load();
    } catch (caught) {
      toast.error(describeApiError(caught, say("drawer.failed", "That did not work")));
    } finally {
      setBusy(false);
    }
  };

  if (error) {
    return (
      <div className="space-y-3 p-6" role="alert">
        <p className="flex items-center gap-2 text-body text-status-danger-ink"><CircleAlert className="size-4" aria-hidden />{error}</p>
        <Button variant="outline" onClick={load}>{say("common.retry", "Retry")}</Button>
      </div>
    );
  }
  if (!appointment) return <div className="space-y-3 p-6" aria-busy="true"><Skeleton className="h-8 w-48" /><Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" /></div>;

  const a = appointment;
  // Clinic port fixes (posmic CLN-A left it): someone who sees another person's appointment but may not act on it (a doctor on
  // another doctor's patient) gets no Check in, Start, Complete, Reschedule, Cancel or note: the server would refuse them (403).
  const acts = canBook && a.mayAct !== false;
  const live = a.status !== "cancelled" && a.status !== "no_show";
  const packageMoney = a.items.reduce((sum, item) => (packages[item.id] && usePackage[item.id] ? sum + num(item.price) : sum), 0);
  const deposit = a.deposit;
  const depositPaid = deposit && deposit.status === "paid" ? num(deposit.amount) : 0;
  const toPay = Math.max(0, num(a.total) - packageMoney - depositPaid);
  const primary = (() => {
    if (!acts) return null;
    switch (a.status) {
      case "requested": return { label: say("drawer.confirm", "Confirm"), run: () => run(() => stepAppointment(a.id, "confirm")) };
      case "confirmed": return { label: say("drawer.checkIn", "Check in"), run: () => run(() => stepAppointment(a.id, "check-in")) };
      case "checked_in": return { label: say("drawer.start", "Start"), run: () => run(() => stepAppointment(a.id, "start")) };
      case "in_progress": return { label: say("drawer.complete", "Complete and take payment"), run: () => takePayment() };
      case "completed": return a.saleId ? { label: say("drawer.openSale", "Open sale"), run: async () => router.push(`/sales/${a.saleId}`) } : null;
      default: return null;
    }
  })();

  async function takePayment() {
    setBusy(true);
    try {
      const answer = await completeAppointment(a.id, "till");
      if (answer.cart) {
        const marks: Record<string, string> = {};
        for (const item of a.items) if (usePackage[item.id] && packages[item.id]) marks[item.id] = packages[item.id]!.holdingId;
        stashAppointmentCart(answer.cart, marks);
        router.push(tillPathFor(a.id));
      } else {
        toast.success(say("drawer.completed", "Appointment completed"));
        onChanged();
        load();
      }
    } catch (caught) {
      toast.error(describeApiError(caught, say("drawer.failed", "That did not work")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-full flex-col">
      <div className="space-y-5 p-6">
        <div className="flex items-center gap-2">
          <StatusMark entry={APPOINTMENT_STATES[a.status]!} label={say(`status.${a.status}`, APPOINTMENT_STATE_WORDS[a.status]!)} />
          <span className="font-mono text-caption text-ink-3">{a.number}</span>
          <span className="ms-auto" />
          {acts && live ? (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label={say("drawer.more", "More actions")}><MoreHorizontal className="size-4" aria-hidden /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {a.status === "requested" || a.status === "confirmed" ? <DropdownMenuItem onSelect={() => setMoving(true)}>{say("drawer.reschedule", "Reschedule")}</DropdownMenuItem> : null}
                {canManage && (a.status === "confirmed" || a.status === "checked_in") ? <DropdownMenuItem onSelect={() => void run(() => stepAppointment(a.id, "no-show"), say("drawer.noShowDone", "Marked as no-show"))}>{say("drawer.noShow", "Mark no-show")}</DropdownMenuItem> : null}
                <DropdownMenuItem className="text-status-danger-ink" onSelect={() => setCancelling(true)}>{say("drawer.cancel", "Cancel appointment")}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          <Button variant="ghost" size="icon" onClick={onClose} aria-label={say("common.close", "Close")}><X className="size-4" aria-hidden /></Button>
        </div>

        <div className="flex items-center gap-3">
          <PersonAvatar name={a.customerName} id={a.customerId} className="size-11" />
          <div className="min-w-0">
            <h2 className="truncate text-title-2 text-ink">{a.customerName}</h2>
            <p className="truncate text-small text-ink-2">{[a.customerPhone, a.customerEmail].filter(Boolean).join(" · ")}</p>
          </div>
        </div>
        {isClinic ? <PatientAlert card={patient} onDay={dayOf(a.startsAt, zone)} /> : null}

        <div>
          <p className="text-title-3 text-ink">{rangeLabel(a.startsAt, a.endsAt, zone, locale)}</p>
          {a.recurrenceId && a.recurrenceIndex ? <p className="text-small text-ink-2">{say("drawer.series", "Part of a series · number {n}", { n: a.recurrenceIndex })}</p> : null}
          {a.status === "cancelled" || a.status === "no_show" ? <p className="mt-1 text-small text-ink-2">{[a.status === "no_show" ? say("drawer.wasNoShow", "Did not come") : a.cancelledByCustomer ? say("drawer.byCustomer", "Cancelled by the customer") : say("drawer.byShop", "Cancelled by the shop"), a.cancelReason, deposit?.status === "kept" ? say("drawer.depositKept", "deposit kept") : deposit?.status === "refunded" ? say("drawer.depositRefunded", "deposit refunded") : null].filter(Boolean).join(" · ")}</p> : null}
        </div>

        <ul className="divide-y divide-border rounded-card border border-border">
          {a.items.map((item) => (
            <li key={item.id} className="flex min-h-14 items-center gap-3 px-4 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-body font-medium text-ink">{item.name}</p>
                <p className="truncate text-small text-ink-2">{[item.employeeName, item.resourceName, durationLabel(item.durationMinutes), item.visitKind ? visitWords(say, item.visitKind) : null].filter(Boolean).join(" · ")}</p>
              </div>
              <span className="text-body tabular-nums text-ink">{fp(num(item.price))}</span>
            </li>
          ))}
        </ul>

        {/* BT T2 Clinic (D-755): the doctor's serial the check-in issued, and where it stands. */}
        {a.serial ? (
          <div className="flex items-center gap-3 rounded-card border border-border px-4 py-3" data-testid="appointment-serial">
            <span className="font-mono text-title-3 text-ink">{a.serial.label}</span>
            <span className="text-small text-ink-2">
              {[a.serial.serviceName, a.serial.nowServing ? say("serial.nowServing", "Now serving {label}", { label: a.serial.nowServing }) : say("serial.noneCalled", "No one called yet"), a.serial.status === "waiting" ? say("serial.ahead", "{n} ahead", { n: a.serial.ahead }) : null].filter(Boolean).join(" · ")}
            </span>
          </div>
        ) : null}

        <dl className="space-y-2 text-small">
          {deposit ? (
            <div className="flex items-center justify-between gap-3">
              <dt className="text-ink-3">{say("drawer.deposit", "Deposit")}</dt>
              <dd className="flex items-center gap-3">
                <StatusMark entry={DEPOSIT_STATES[deposit.status]!} look="cell" label={say(`deposit.${deposit.status}`, DEPOSIT_STATE_WORDS[deposit.status]!)} />
                <span className="tabular-nums">{fp(num(deposit.amount))}</span>
                {deposit.status === "due" && acts ? (
                  <Button variant="link" size="sm" disabled={busy} onClick={() => void run(async () => { const link = await makeDepositLink(a.id); if (link.payUrl) await navigator.clipboard?.writeText(link.payUrl).catch(() => undefined); }, say("drawer.linkMade", "Pay link made and copied"))}>{say("drawer.sendLink", "Send pay link")}</Button>
                ) : null}
              </dd>
            </div>
          ) : null}
          {/* P3B (D-670): a late-cancellation or no-show fee: what the deposit paid of it, and the rest on the customer's account. */}
          {a.feeAmount && num(a.feeAmount) > 0 ? (
            <div className="flex items-start justify-between gap-3">
              <dt className="text-ink-3">{a.status === "no_show" ? say("drawer.noShowFee", "No-show fee") : say("drawer.lateFee", "Late cancellation fee")}</dt>
              <dd className="space-y-0.5 text-end">
                <span className="block tabular-nums">{fp(num(a.feeAmount))}</span>
                {a.feeKept && num(a.feeKept) > 0 ? <span className="block text-ink-2">{say("drawer.feeFromDeposit", "{amount} from the deposit", { amount: fp(num(a.feeKept)) })}</span> : null}
                {a.feeCharge ? (
                  <span className={a.feeCharge.voided ? "block text-ink-3 line-through" : "block text-ink-2"}>
                    {a.feeCharge.voided
                      ? say("drawer.feeVoided", "{amount} on account, voided ({number})", { amount: fp(num(a.feeCharge.amount)), number: a.feeCharge.number })
                      : say("drawer.feeOnAccount", "{amount} on account ({number}), {due} still owed", { amount: fp(num(a.feeCharge.amount)), number: a.feeCharge.number, due: fp(num(a.feeCharge.due)) })}
                  </span>
                ) : null}
              </dd>
            </div>
          ) : null}
          {a.items.map((item) =>
            packages[item.id] ? (
              <div key={`pkg-${item.id}`} className="flex items-center justify-between gap-3">
                <dt className="text-ink-3">{say("drawer.package", "Package")}</dt>
                <dd className="flex items-center gap-3">
                  <span className="text-ink-2">{packages[item.id]!.planName} · {say("drawer.left", "{n} left", { n: packages[item.id]!.left })}</span>
                  <Switch checked={Boolean(usePackage[item.id])} onCheckedChange={(value) => setUsePackage((current) => ({ ...current, [item.id]: value }))} aria-label={say("drawer.usePackage", "Use")} disabled={!canBook || a.status === "completed"} />
                </dd>
              </div>
            ) : null,
          )}
          <div className="flex items-center justify-between gap-3 border-t border-border pt-2 text-body font-semibold">
            <dt>{say("drawer.toPay", "To pay")}</dt>
            <dd className="tabular-nums">{fp(toPay)}</dd>
          </div>
        </dl>

        {a.note ? <blockquote className="border-s-2 border-border ps-3 text-small text-ink-2">{a.note}</blockquote> : null}
        <div className="space-y-1.5">
          <Label htmlFor="staff-note">{say("drawer.staffNote", "Staff note")}</Label>
          <Textarea id="staff-note" rows={2} value={staffNote} disabled={!acts} onChange={(event) => setStaffNote(event.target.value)} onBlur={() => staffNote !== (a.staffNote ?? "") && void run(() => saveNotes(a.id, { staffNote: staffNote || null }))} />
        </div>
      </div>

      {primary || (acts && (a.status === "requested" || a.status === "confirmed")) || (canRecord && ["confirmed", "checked_in", "in_progress", "completed"].includes(a.status)) ? (
        <div className="sticky bottom-0 mt-auto flex flex-wrap items-center justify-end gap-2 border-t border-border bg-card p-4">
          {canRecord && ["confirmed", "checked_in", "in_progress", "completed"].includes(a.status) ? (
            <Button
              variant="outline"
              disabled={busy}
              data-testid="appointment-visit-record"
              onClick={() => void openVisitForAppointment(a.id).then((visit) => router.push(`/clinic/visits/${visit.id}`)).catch((caught) => toast.error(describeApiError(caught, say("drawer.failed", "That did not work"))))}
            >
              {say("drawer.visitRecord", "Visit record")}
            </Button>
          ) : null}
          {acts && (a.status === "requested" || a.status === "confirmed") ? <Button variant="outline" onClick={() => setMoving(true)} disabled={busy}>{say("drawer.reschedule", "Reschedule")}</Button> : null}
          {primary ? <Button onClick={() => void primary.run()} disabled={busy} data-testid="appointment-primary">{primary.label}</Button> : null}
        </div>
      ) : null}

      {moving ? <RescheduleDialog appointment={a} zone={zone} onClose={() => setMoving(false)} onDone={() => { setMoving(false); onChanged(); load(); }} say={say} /> : null}
      {cancelling ? <CancelDialog appointment={a} onClose={() => setCancelling(false)} onDone={() => { setCancelling(false); onChanged(); load(); }} say={say} fp={fp} /> : null}
    </div>
  );
}

function RescheduleDialog({ appointment, zone, onClose, onDone, say }: { appointment: Appointment; zone: string; onClose: () => void; onDone: () => void; say: Say }) {
  const locale = useLocale();
  const [day, setDay] = useState(dayOf(appointment.startsAt, zone));
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [picked, setPicked] = useState<Slot | null>(null);
  const [scope, setScope] = useState<"this" | "following">("this");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const first = appointment.items[0]!;
  // Every service of the appointment, so a time is offered only when they all fit back to back.
  const chain = slotItems(appointment.items.map((item) => ({ productId: item.productId, employeeId: item.employeeId })));
  useEffect(() => {
    setSlots(null);
    setPicked(null);
    getSlots({ locationId: appointment.locationId, productId: first.productId, fromDay: day, toDay: day, ...(first.employeeId ? { employeeId: first.employeeId } : {}), exceptAppointmentId: appointment.id, ...(chain ? { items: chain } : {}) })
      .then((answer) => setSlots(answer.days.flatMap((entry) => entry.slots)))
      .catch(() => setSlots([]));
  }, [day, appointment, first.productId, first.employeeId, chain]);
  const save = async () => {
    if (!picked) return;
    setBusy(true);
    setProblem(null);
    try {
      await rescheduleAppointment(appointment.id, { startsAt: picked.startsAt, scope, notify: true, expectedVersion: appointment.version });
      toast.success(say("drawer.moved", "Moved to {time}", { time: new Intl.DateTimeFormat(locale, { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(picked.startsAt)) }));
      onDone();
    } catch (caught) {
      setProblem(describeApiError(caught, say("drawer.failed", "That did not work")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className={`max-w-[520px] ${ABOVE_SHEET}`}>
        <DialogHeader><DialogTitle>{say("drawer.reschedule", "Reschedule")}</DialogTitle><DialogDescription>{say("drawer.rescheduleHelp", "Choose another time. The customer is told.")}</DialogDescription></DialogHeader>
        <DateField value={day} onChange={setDay} disableBefore={new Date(`${todayIn(zone)}T00:00:00`)} />
        {slots === null ? <Skeleton className="h-20 w-full" /> : slots.length === 0 ? <p className="text-small text-ink-2">{say("create.noFree", "No free times on {date}", { date: day })}</p> : <SlotChips slots={slots} value={picked?.startsAt ?? null} onPick={setPicked} zone={zone} locale={locale} />}
        {appointment.recurrenceId ? (
          <div className="space-y-1 text-small" role="radiogroup" aria-label={say("drawer.scope", "Change which appointments")}>
            <p className="font-medium">{say("drawer.seriesAsk", "Change only this appointment or this and the following ones?")}</p>
            {(["this", "following"] as const).map((value) => (
              <label key={value} className="flex items-center gap-2"><input type="radio" name="scope" checked={scope === value} onChange={() => setScope(value)} />{value === "this" ? say("drawer.onlyThis", "Only this one") : say("drawer.following", "This and the following ones")}</label>
            ))}
          </div>
        ) : null}
        {problem ? <p role="alert" className="text-small text-status-danger-ink">{problem}</p> : null}
        <DialogFooter><Button variant="outline" onClick={onClose}>{say("common.cancel", "Cancel")}</Button><Button onClick={() => void save()} disabled={!picked || busy}>{say("common.save", "Save")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CancelDialog({ appointment, onClose, onDone, say, fp }: { appointment: Appointment; onClose: () => void; onDone: () => void; say: Say; fp: (value: number) => string }) {
  const [reason, setReason] = useState("customer");
  const [tell, setTell] = useState(true);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof cancelPreview>> | null>(null);
  const [busy, setBusy] = useState(false);
  const byShop = reason === "shop";
  useEffect(() => {
    setPreview(null);
    cancelPreview(appointment.id, byShop).then(setPreview).catch(() => setPreview(null));
  }, [appointment.id, byShop]);
  const outcome = !appointment.deposit || !preview || num(preview.deposit) === 0
    ? say("cancel.noDeposit", "No deposit is held.")
    : num(preview.keep) > 0
      ? say("cancel.kept", "{name}'s deposit of {amount} will be kept: it is less than the free cancellation time before.", { name: appointment.customerName, amount: fp(num(preview.keep)) })
      : say("cancel.refunded", "{name}'s deposit of {amount} will be refunded.", { name: appointment.customerName, amount: fp(num(preview.refund)) });
  // P3B (D-670): what the fee asks beyond the deposit goes on the customer's account.
  const charged = preview && num(preview.charge) > 0 ? say("cancel.charged", "A fee of {amount} goes on {name}'s account.", { name: appointment.customerName, amount: fp(num(preview.charge)) }) : null;
  const submit = async () => {
    setBusy(true);
    try {
      await cancelAppointment(appointment.id, { reason: ({ customer: "Customer asked", shop: "Shop closed", other: "Other" } as Record<string, string>)[reason] ?? reason, byShop, tellCustomer: tell, scope: "this" });
      toast.success(say("cancel.done", "Appointment cancelled"));
      onDone();
    } catch (caught) {
      toast.error(describeApiError(caught, say("drawer.failed", "That did not work")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className={`max-w-[400px] ${ABOVE_SHEET}`}>
        <DialogHeader><DialogTitle>{say("cancel.title", "Cancel this appointment?")}</DialogTitle><DialogDescription>{charged ? `${outcome} ${charged}` : outcome}</DialogDescription></DialogHeader>
        <NativeSelect value={reason} onChange={(event) => setReason(event.target.value)} aria-label={say("cancel.reason", "Reason")}>
          <option value="customer">{say("cancel.customer", "Customer asked")}</option>
          <option value="shop">{say("cancel.shop", "Shop closed")}</option>
          <option value="other">{say("cancel.other", "Other")}</option>
        </NativeSelect>
        <label className="flex items-center gap-2 text-small"><Checkbox checked={tell} onCheckedChange={(value) => setTell(value === true)} />{say("cancel.tell", "Tell the customer")}</label>
        <DialogFooter><Button variant="outline" onClick={onClose}>{say("cancel.keep", "Keep it")}</Button><Button variant="destructive" onClick={() => void submit()} disabled={busy}>{say("drawer.cancel", "Cancel appointment")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** BT T2 Clinic (D-755): a consultation's kind of visit in words. */
export function visitWords(say: Say, kind: VisitKind): string {
  return kind === "follow_up" ? say("visit.follow_up", "Follow-up") : kind === "report" ? say("visit.report", "Report only") : say("visit.new", "New visit");
}

// ── Create ────────────────────────────────────────────────────────────────────────────────────────
interface Row {
  key: string;
  productId: string;
  employeeId: string;
}

function CreatePane({ seed, zone, locationId, onClose, onChanged, onWaitlist }: DrawerProps & { seed: Extract<DrawerMode, { kind: "create" }> }) {
  const say = useSay();
  const locale = useLocale();
  const fp = useCurrencyFormatter();
  const [services, setServices] = useState<Array<{ id: string; name: string; price: string }>>([]);
  const [staff, setStaff] = useState<StaffSetup[]>([]);
  // Clinic port C (posmic CLN-C, D-943): a clinic books a patient with a doctor.
  const isClinic = useShell()?.features?.includes("clinic.records") === true;
  const [customer, setCustomer] = useState<{ id: string; name: string; phone: string | null } | null>(null);
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<Array<{ id: string; name: string; phone: string | null }>>([]);
  const [fresh, setFresh] = useState<{ name: string; phone: string; email: string } | null>(null);
  const [rows, setRows] = useState<Row[]>([{ key: newKey(), productId: "", employeeId: "" }]);
  const [day, setDay] = useState(seed.startsAt ? dayOf(seed.startsAt, zone) : todayIn(zone));
  const [slots, setSlots] = useState<Slot[] | null>(null);
  // Who has no shift on the day, and the next day (within LOOK_AHEAD_DAYS) that has a free time.
  const [offDuty, setOffDuty] = useState<string[]>([]);
  const [nextDay, setNextDay] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(seed.startsAt ?? null);
  const [repeat, setRepeat] = useState("none");
  const [count, setCount] = useState(8);
  const [depositLink, setDepositLink] = useState(false);
  const [depositAmount, setDepositAmount] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [idempotencyKey] = useState(newKey);
  const location = seed.locationId || locationId;
  // BT T2 Clinic (D-755): what a doctor's consultation costs this patient (the booking runs the same rule), and a report-only visit.
  const [quote, setQuote] = useState<ConsultationQuote | null>(null);
  const [reportVisit, setReportVisit] = useState(false);
  const [quoteProblem, setQuoteProblem] = useState<string | null>(null);

  useEffect(() => {
    listServiceProducts().then(setServices).catch(() => setServices([]));
    listStaff({ locationId: location }).then((answer) => setStaff(answer.items.filter((person) => person.isBookable))).catch(() => setStaff([]));
  }, [location]);
  useEffect(() => {
    if (term.trim().length < 2) return void setHits([]);
    const timer = setTimeout(() => searchCustomers(term.trim()).then(setHits).catch(() => setHits([])), 250);
    return () => clearTimeout(timer);
  }, [term]);

  const first = rows[0]!;
  const firstService = first.productId;
  // Every chosen service, so a time is offered only when they all fit back to back (as the booking checks).
  const chain = firstService ? slotItems(rows.filter((row) => row.productId).map((row) => ({ productId: row.productId, employeeId: row.employeeId || null }))) : undefined;
  useEffect(() => {
    if (!firstService) return void setSlots(null);
    setSlots(null);
    setOffDuty([]);
    setNextDay(null);
    let live = true;
    getSlots({ locationId: location, productId: firstService, fromDay: day, toDay: addDays(day, LOOK_AHEAD_DAYS), ...(first.employeeId ? { employeeId: first.employeeId } : {}), ...(chain ? { items: chain } : {}) })
      .then((answer) => {
        if (!live) return;
        const [today, ...later] = answer.days;
        setSlots(today?.slots ?? []);
        setOffDuty(today?.offDuty ?? []);
        setNextDay(later.find((entry) => entry.slots.length > 0)?.day ?? null);
      })
      .catch(() => live && setSlots([]));
    return () => {
      live = false;
    };
  }, [location, firstService, first.employeeId, day, chain]);

  const pickedPerson = first.employeeId || (picked ? (slots?.find((slot) => slot.startsAt === picked)?.employeeId ?? "") : "");
  useEffect(() => {
    setQuoteProblem(null);
    if (!customer || !firstService || !pickedPerson || !picked) return void setQuote(null);
    quoteConsultation({ locationId: location, customerId: customer.id, employeeId: pickedPerson, productId: firstService, startsAt: picked, ...(reportVisit ? { visitKind: "report" as const } : {}) })
      .then(setQuote)
      .catch((caught) => {
        setQuote(null);
        setQuoteProblem(describeApiError(caught, say("drawer.failed", "That did not work")));
      });
  }, [customer, firstService, pickedPerson, picked, location, reportVisit, say]);

  const total = useMemo(() => rows.reduce((sum, row, index) => sum + (index === 0 && quote ? num(quote.fee) : num(services.find((service) => service.id === row.productId)?.price)), 0), [rows, services, quote]);
  const canBookNow = Boolean(picked && rows.every((row) => row.productId) && (customer || (fresh && fresh.name.trim())) && !(reportVisit && quoteProblem));

  const submit = async (bookRest = false) => {
    if (!picked) return;
    setBusy(true);
    setProblem(null);
    try {
      const answer = await createAppointment({
        locationId: location,
        ...(customer ? { customerId: customer.id } : { newCustomer: { name: fresh!.name.trim(), phone: fresh!.phone.trim() || null, email: fresh!.email.trim() || null } }),
        items: rows.map((row, index) => ({ productId: row.productId, employeeId: row.employeeId || null, ...(index === 0 && reportVisit ? { visitKind: "report" as const } : {}) })),
        startsAt: picked,
        note: note.trim() || null,
        ...(repeat !== "none" ? { repeat: { frequency: repeat as "weekly" | "biweekly" | "monthly", count, bookRest } } : {}),
        sendDepositLink: depositLink,
        ...(depositLink && depositAmount ? { depositAmount: Number(depositAmount) } : {}),
        idempotencyKey,
      });
      if (answer.depositError) toast.warning(answer.depositError);
      toast.success(say("create.booked", "Appointment booked"));
      onChanged();
      onClose();
    } catch (caught) {
      const text = describeApiError(caught, say("drawer.failed", "That did not work"));
      setProblem(/taken|full|busy|not working|blocked/i.test(text) ? `${text} ${say("create.chooseAnother", "Choose another time.")}` : text);
      if (/taken/i.test(text)) setPicked(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-full flex-col">
      <div className="flex items-center border-b border-border px-6 py-3">
        <h2 className="text-title-2">{say("drawer.new", "New appointment")}</h2>
        <span className="ms-auto" />
        <Button variant="ghost" size="icon" onClick={onClose} aria-label={say("common.close", "Close")}><X className="size-4" aria-hidden /></Button>
      </div>
      <div className="space-y-5 p-6">

        <div className="space-y-1.5">
          <Label htmlFor="appt-customer" required>{isClinic ? say("create.patient", "Patient") : say("create.customer", "Customer")}</Label>
          {customer ? (
            <div className="flex min-h-10 items-center gap-3 rounded-field border border-border px-3 py-1.5">
              <PersonAvatar name={customer.name} id={customer.id} className="size-8" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body font-medium text-ink">{customer.name}</span>
                {customer.phone ? <span className="block truncate text-caption text-ink-3">{customer.phone}</span> : null}
              </span>
              <Button variant="link" size="sm" onClick={() => setCustomer(null)}>{say("create.change", "Change")}</Button>
            </div>
          ) : fresh ? (
            <div className="grid gap-2 sm:grid-cols-3">
              <Input aria-label={say("create.name", "Name")} placeholder={say("create.name", "Name")} value={fresh.name} onChange={(event) => setFresh({ ...fresh, name: event.target.value })} />
              <Input aria-label={say("create.phone", "Phone")} placeholder={say("create.phone", "Phone")} value={fresh.phone} onChange={(event) => setFresh({ ...fresh, phone: event.target.value })} />
              <Input aria-label={say("create.email", "Email")} placeholder={say("create.email", "Email")} value={fresh.email} onChange={(event) => setFresh({ ...fresh, email: event.target.value })} />
            </div>
          ) : (
            <>
              <div className="relative"><Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden /><Input id="appt-customer" className="ps-9" value={term} onChange={(event) => setTerm(event.target.value)} placeholder={say("create.customerSearch", "Search by name or phone")} /></div>
              {hits.length > 0 ? <ul className="divide-y divide-border rounded-field border border-border">{hits.map((hit) => <li key={hit.id}><PlainButton type="button" className="flex w-full justify-between px-3 py-2 text-start hover:bg-muted" onClick={() => { setCustomer(hit); setTerm(""); setHits([]); }}><span>{hit.name}</span><span className="text-small text-ink-3">{hit.phone}</span></PlainButton></li>)}</ul> : null}
              <Button variant="link" size="sm" onClick={() => setFresh({ name: term, phone: "", email: "" })}><Plus className="me-1 size-3.5" aria-hidden />{isClinic ? say("create.newPatient", "New patient") : say("create.newCustomer", "New customer")}</Button>
            </>
          )}
        </div>

        <div className="space-y-2">
          {rows.map((row) => (
            <div key={row.key} className="grid grid-cols-[1fr_auto] items-center gap-2 sm:grid-cols-[1.4fr_1fr_auto]">
              <NativeSelect aria-label={say("create.service", "Service")} value={row.productId} onChange={(event) => setRows((current) => current.map((entry) => (entry.key === row.key ? { ...entry, productId: event.target.value } : entry)))}>
                <option value="">{say("create.chooseService", "Choose a service")}</option>
                {services.map((service) => <option key={service.id} value={service.id}>{service.name}</option>)}
              </NativeSelect>
              <NativeSelect aria-label={isClinic ? say("create.doctor", "Doctor") : say("create.staff", "Staff")} className="max-sm:col-start-1" value={row.employeeId} onChange={(event) => setRows((current) => current.map((entry) => (entry.key === row.key ? { ...entry, employeeId: event.target.value } : entry)))}>
                <option value="">{say("create.anyone", "Anyone available")}</option>
                {staff.map((person) => <option key={person.employeeId} value={person.employeeId}>{person.name}</option>)}
              </NativeSelect>
              {rows.length > 1 ? <Button variant="ghost" size="icon" aria-label={say("create.remove", "Remove")} onClick={() => setRows((current) => current.filter((entry) => entry.key !== row.key))}><X className="size-4" aria-hidden /></Button> : <span />}
            </div>
          ))}
          <Button variant="ghost" size="sm" onClick={() => setRows((current) => [...current, { key: newKey(), productId: "", employeeId: "" }])}><Plus className="me-1 size-3.5" aria-hidden />{say("create.addService", "Add service")}</Button>
        </div>

        <div className="space-y-2">
          <Label>{say("create.date", "Date")}</Label>
          <div className="max-w-56"><DateField value={day} onChange={(value) => { setDay(value); setPicked(null); }} disableBefore={new Date(`${todayIn(zone)}T00:00:00`)} /></div>
          {!firstService ? <p className="text-small text-ink-3">{say("create.pickService", "Choose a service to see free times.")}</p> : slots === null ? <Skeleton className="h-20 w-full" /> : slots.length === 0 ? (
            <div className="space-y-1 text-small" data-testid="appointment-no-free">
              <p className="font-medium">{say("create.noFree", "No free times on {date}", { date: dayLabelOfDay(day, locale) })}</p>
              {/* Why, when it is a missing shift, and where to add one. */}
              {offDuty.length > 0 ? (
                <p className="text-ink-2">
                  {offDuty.length === 1 ? say("create.noShiftOne", "{name} has no shift on {date}.", { name: offDuty[0]!, date: dayLabelOfDay(day, locale) }) : say("create.noShiftMany", "{names} have no shift on {date}.", { names: offDuty.join(", "), date: dayLabelOfDay(day, locale) })}{" "}
                  <Link className="font-medium text-ink underline underline-offset-4" href="/hr/roster">{say("create.openRoster", "Open the roster")}</Link>
                </p>
              ) : null}
              {/* "Try <day>" names a day that really has a free time (within LOOK_AHEAD_DAYS), else it is not shown. */}
              <div className="flex flex-wrap items-center gap-x-4">{nextDay ? <Button variant="link" size="sm" className="h-auto p-0" onClick={() => { setDay(nextDay); setPicked(null); }}>{say("create.nextFree", "Try {date}", { date: dayLabelOfDay(nextDay, locale) })}</Button> : null}{onWaitlist ? <Button variant="link" size="sm" className="h-auto p-0" onClick={() => onWaitlist({ productId: firstService, day })}>{say("create.waitlist", "Add to waiting list")}</Button> : null}</div>
            </div>
          ) : (
            <>
              <SlotChips slots={slots} value={picked} onPick={(slot) => { setPicked(slot.startsAt); setProblem(null); }} zone={zone} locale={locale} />
              {picked ? <p className="flex items-center gap-2 text-small text-status-success-ink"><span aria-hidden className="size-2 rounded-full bg-status-success" />{say("create.free", "{names} free", { names: slots.find((slot) => slot.startsAt === picked) ? (staff.find((person) => person.employeeId === slots.find((slot) => slot.startsAt === picked)!.employeeId)?.name ?? say("create.someone", "Someone")) : "" })}</p> : null}
            </>
          )}
          {problem ? <p role="alert" className="flex items-center gap-2 text-small text-status-danger-ink"><CircleAlert className="size-4" aria-hidden />{problem}</p> : null}
        </div>

        {quote || reportVisit ? (
          <div className="space-y-1.5 rounded-card border border-border px-4 py-3" data-testid="consultation-quote">
            {quote ? <p className="text-small text-ink">{say("visit.fee", "{kind}: {fee}", { kind: visitWords(say, quote.kind), fee: fp(num(quote.fee)) })}</p> : null}
            <label className="flex items-center gap-2 text-small"><Checkbox checked={reportVisit} onCheckedChange={(value) => setReportVisit(value === true)} />{say("visit.reportOnly", "Report-only visit")}</label>
            {quoteProblem ? <p role="alert" className="text-small text-status-danger-ink">{quoteProblem}</p> : null}
          </div>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="appt-repeat">{say("create.repeat", "Repeat")}</Label>
            <NativeSelect id="appt-repeat" value={repeat} onChange={(event) => setRepeat(event.target.value)}>
              <option value="none">{say("create.noRepeat", "Does not repeat")}</option>
              <option value="weekly">{say("create.weekly", "Every week")}</option>
              <option value="biweekly">{say("create.biweekly", "Every 2 weeks")}</option>
              <option value="monthly">{say("create.monthly", "Every month")}</option>
            </NativeSelect>
          </div>
          {repeat !== "none" ? <div className="space-y-1.5"><Label htmlFor="appt-count">{say("create.endsAfter", "Ends after (times)")}</Label><Input id="appt-count" type="number" min={2} max={52} value={count} onChange={(event) => setCount(Math.min(52, Math.max(2, Number(event.target.value) || 2)))} /></div> : null}
        </div>

        {repeat === "none" ? (
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-small"><Checkbox checked={depositLink} onCheckedChange={(value) => setDepositLink(value === true)} />{say("create.depositLink", "Send a deposit link")}</label>
            {depositLink ? <Input type="number" min={0} inputMode="decimal" className="max-w-48" aria-label={say("create.depositAmount", "Deposit amount")} placeholder={say("create.depositAmount", "Deposit amount")} value={depositAmount} onChange={(event) => setDepositAmount(event.target.value)} /> : null}
          </div>
        ) : null}

        <div className="space-y-1.5"><Label htmlFor="appt-note">{say("create.note", "Note")}</Label><Textarea id="appt-note" rows={2} value={note} onChange={(event) => setNote(event.target.value)} /></div>
        <p className="text-small text-ink-2">{say("create.total", "Total")}: <span className="tabular-nums font-medium text-ink">{fp(total)}</span></p>
      </div>
      <div className="sticky bottom-0 mt-auto flex justify-end gap-2 border-t border-border bg-card p-4">
        <Button variant="outline" onClick={onClose}>{say("common.cancel", "Cancel")}</Button>
        <Button onClick={() => void submit(true)} disabled={!canBookNow || busy} data-testid="appointment-book">{say("create.book", "Book")}</Button>
      </div>
    </div>
  );
}

export { fromLocal, toLocal };

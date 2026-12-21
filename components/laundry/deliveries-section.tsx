"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { CustomerPicker, StaffSelect, useBranches, type PickedCustomer } from "@/components/jobs/job-pickers";
import { EmptyState } from "@/components/common/empty-state";
import { FilterField, FiltersBar } from "@/components/common/filters-bar";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { MomentField } from "@/components/common/moment-field";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { PagePrimary } from "@/components/common/section-page";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { Bike } from "@/components/icons/i/bike";
import { Truck } from "@/components/icons/i/truck";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Tabs } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { SignaturePad, type SignatureValue } from "@/components/patterns/signature-pad";
import { describeApiError } from "@/lib/api/client";
import { findJobs, lGet, lPost, lPut, newKey, type CustomerAddress, type Errand, type ErrandStatus, type JobGarments, type JobHit, type Rider, type RunList } from "@/lib/laundry/laundry-api";
import { LAUNDRY_FAIL_REASONS } from "@/lib/laundry/laundry-sections";
import { printRunSheet } from "@/lib/laundry/run-sheet";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import type { LaundryCan } from "./laundry-page";
import { RiderCashSection } from "./rider-cash-section";

/**
 * BT L2 Laundry (D-783, 11-laundry.md "Pickup ও delivery"): pickups and drop-offs.
 *
 * - The day's runs (the dispatcher, `jobs.update`): book a pickup (for a job, or a customer: a job card is opened) or a
 *   drop-off (a job's garments: none chosen means every garment still in the shop, and the job is handed over at the door),
 *   with an address from the customer's address book, a time window, a rider and the charge (the shop's unless typed: it
 *   joins the job's charge line). A drop-off's door code is shown once to give the customer (and again with "New code").
 *   Give a run a rider, move it, cancel it.
 * - My runs (a rider, `laundry.rider`): the day's runs in order; on the way; done at the door with the customer's code or
 *   signature (a pickup with how many garments came); or failed with the reason.
 * - Riders (the manager): the staff members who ride, with a phone and a vehicle.
 *
 * BT L3 (D-787): the door code goes to the customer by WhatsApp or SMS (Settings → Laundry: at booking or when the rider
 * leaves), shown here only when no channel can carry it; "New code" once per run. Cash on delivery at booking and at the door
 * (the rider confirms the balance taken). The run list (a rider's own, or any rider's for the dispatcher) in a set order:
 * move up or down, saved for the day, the run sheet printed in that order; the cash the rider holds with the shop's warning.
 * Rider cash: what each rider holds and its age; a cashier takes it into a drawer.
 */

type View = "day" | "mine" | "riders" | "cash";

const today = () => new Date().toISOString().slice(0, 10);
const toIso = (local: string) => (local ? new Date(local).toISOString() : "");
const statusVariant = (status: ErrandStatus): "success" | "warning" | "danger" | "neutral" | "info" =>
  status === "done" ? "success" : status === "failed" ? "danger" : status === "out" ? "info" : status === "cancelled" ? "neutral" : "warning";

interface Booking {
  kind: "pickup" | "delivery";
  job: JobHit | null;
  customer: PickedCustomer | null;
  locationId: string;
  addresses: CustomerAddress[];
  addressId: string;
  from: string;
  to: string;
  riderId: string;
  charge: string;
  garments: JobGarments | null;
  garmentIds: string[];
  note: string;
  /** BT L3 (D-787): cash on delivery (a whole-job drop-off). */
  cod: boolean;
}

export function DeliveriesSection({ can }: { can: LaundryCan }) {
  const t = useTranslations("laundry.deliveries");
  const branches = useBranches();
  const formatMoney = useCurrencyFormatter();
  const money = (amount: string) => formatMoney(Number(amount));
  const [view, setView] = useState<View>(can.update ? "day" : "mine");
  const [day, setDay] = useState(today());
  const [errands, setErrands] = useState<Errand[] | null>(null);
  const [runs, setRuns] = useState<RunList | null>(null);
  const [riders, setRiders] = useState<Rider[]>([]);
  const [booking, setBooking] = useState<Booking | null>(null);
  const [jobTerm, setJobTerm] = useState("");
  const [jobHits, setJobHits] = useState<JobHit[]>([]);
  const [shownOtp, setShownOtp] = useState<{ number: string; otp: string } | null>(null);
  const [door, setDoor] = useState<{ errand: Errand; otp: string; signature: SignatureValue | null; receiver: string; count: string; cash: boolean } | null>(null);
  const [runRider, setRunRider] = useState("");
  const [failing, setFailing] = useState<{ id: string; reason: string; note: string } | null>(null);
  const [riderDraft, setRiderDraft] = useState<{ id: string | null; staffId: string; locationId: string; phone: string; vehicle: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [list, people] = await Promise.all([
        view === "day" ? lGet<{ errands: Errand[] }>("/errands", { day, limit: 200 }) : Promise.resolve(null),
        lGet<{ riders: Rider[] }>("/riders", view === "riders" ? { includeArchived: "1" } : undefined),
      ]);
      setRiders(people.riders);
      if (list) setErrands(list.errands);
      if (view === "mine") setRuns(await lGet<RunList>("/errands/runs", runRider ? { day, riderId: runRider } : { day }));
    } catch (error) {
      if (view === "mine") setRuns(null);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [view, day, runRider, t]);
  useEffect(() => void load(), [load]);

  /** BT L3 (D-787): what the shop was told about a door code (sent, waits for the rider, or shown once). */
  const codeNotice = (number: string, otp: string | null, via: "whatsapp" | "sms" | null) => {
    if (otp) setShownOtp({ number, otp });
    else if (via) toast.success(t("codeSent", { number, via: t(`channels.${via}`) }));
  };

  const run = async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await work();
      await load();
      if (done) toast.success(done);
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  const addressesOf = async (customerId: string): Promise<CustomerAddress[]> => {
    const profile = await lGet<{ addresses: CustomerAddress[] }>(`/customers/${customerId}`);
    return profile.addresses.filter((address) => address.status === "active");
  };

  const pickJob = async (hit: JobHit) => {
    if (!booking) return;
    try {
      const [addresses, garments] = await Promise.all([addressesOf(hit.customer.id), lGet<JobGarments>(`/jobs/${hit.id}/garments`)]);
      setBooking({ ...booking, job: hit, customer: null, locationId: hit.locationId, addresses, addressId: addresses[0]?.id ?? "", garments, garmentIds: [] });
      setJobHits([]);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  };

  const pickCustomer = async (customer: PickedCustomer | null) => {
    if (!booking) return;
    if (!customer) {
      setBooking({ ...booking, customer: null, addresses: [], addressId: "" });
      return;
    }
    try {
      const addresses = await addressesOf(customer.id);
      setBooking({ ...booking, customer, job: null, garments: null, addresses, addressId: addresses[0]?.id ?? "" });
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  };

  const book = () =>
    run(async () => {
      const b = booking!;
      const answer = await lPost<{ errand: Errand; otp: string | null; codeSentVia: "whatsapp" | "sms" | null }>(
        "/errands",
        {
          kind: b.kind,
          jobId: b.job?.id ?? null,
          customerId: b.job ? null : (b.customer?.id ?? null),
          locationId: b.job ? null : b.locationId || null,
          addressId: b.addressId,
          windowStart: toIso(b.from),
          windowEnd: toIso(b.to),
          riderId: b.riderId || null,
          charge: b.charge.trim() ? b.charge.trim() : null,
          garmentIds: b.kind === "delivery" ? b.garmentIds : [],
          note: b.note.trim() || null,
          cashOnDelivery: b.kind === "delivery" && b.garmentIds.length === 0 && b.cod,
        },
        newKey(),
      );
      codeNotice(answer.errand.number, answer.otp, answer.codeSentVia);
      setBooking(null);
    }, t("booked"));

  const finish = () =>
    run(async () => {
      const d = door!;
      await lPost(`/errands/${d.errand.id}/complete`, {
        otp: d.errand.kind === "delivery" && d.otp.trim() ? d.otp.trim() : null,
        signaturePng: d.signature?.png ?? null,
        receiverName: d.receiver.trim() || d.signature?.signerName || null,
        garmentCount: d.errand.kind === "pickup" ? Number(d.count) || null : null,
        collectCash: d.errand.cashOnDelivery ? d.cash : null,
      });
      setDoor(null);
    }, t("done"));

  const errandRow = (errand: Errand, mine: boolean) => (
    <li key={errand.id} className="space-y-1.5 px-3 py-2.5 text-small">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          <strong>{errand.number}</strong> · {t(`kinds.${errand.kind}`)} · {new Date(errand.windowStart).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}–{new Date(errand.windowEnd).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · {errand.customerName} · {errand.jobNumber}
        </span>
        <span className="flex items-center gap-1">
          {errand.late ? <Badge variant="danger">{t("late")}</Badge> : null}
          <Badge variant={statusVariant(errand.status)}>{t(`status.${errand.status}`)}</Badge>
        </span>
      </div>
      <p className="text-ink-3">
        {errand.address}
        {errand.phone ? ` · ${errand.phone}` : ""}
        {errand.garmentNumbers.length > 0 ? ` · ${errand.garmentNumbers.join(", ")}` : errand.kind === "delivery" ? ` · ${t("wholeJob")}` : ""}
        {` · ${t("charge", { amount: money(errand.charge) })}`}
        {errand.cashOnDelivery ? <Badge className="ms-1" variant="warning">{errand.cashCollected !== null ? t("codCollected", { amount: money(errand.cashCollected) }) : t("cod")}</Badge> : null}
        {errand.codeSentVia ? <Badge className="ms-1" variant="info">{t("codeSentBadge", { via: t(`channels.${errand.codeSentVia}`) })}</Badge> : null}
        {errand.failReason ? ` · ${t(`reasons.${errand.failReason}`)}` : ""}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {!mine && can.update && ["requested", "assigned", "failed"].includes(errand.status) ? (
          <NativeSelect aria-label={t("rider")} value={errand.riderId ?? ""} onChange={(event) => void run(() => lPut(`/errands/${errand.id}`, { riderId: event.target.value || null }))}>
            <option value="">{t("noRider")}</option>
            {riders.filter((rider) => rider.status === "active").map((rider) => <option key={rider.id} value={rider.id}>{rider.name}</option>)}
          </NativeSelect>
        ) : errand.riderName ? (
          <span className="text-ink-3">{errand.riderName}</span>
        ) : null}
        {(mine || can.update) && errand.status === "assigned" ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run(() => lPost(`/errands/${errand.id}/out`))}>{t("onTheWay")}</Button> : null}
        {(mine || can.update) && (errand.status === "assigned" || errand.status === "out") ? (
          <>
            <Button size="sm" disabled={busy} onClick={() => setDoor({ errand, otp: "", signature: null, receiver: "", count: "", cash: false })}>{t("atTheDoor")}</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setFailing({ id: errand.id, reason: "not_home", note: "" })}>{t("failed")}</Button>
          </>
        ) : null}
        {mine && runs && !["done", "cancelled"].includes(errand.status) ? (
          <>
            <Button size="sm" variant="ghost" aria-label={t("moveUp")} disabled={busy} onClick={() => void run(() => lPost("/runs/move", { riderId: runs.riderId, day: runs.day, errandId: errand.id, direction: "up" }))}>↑</Button>
            <Button size="sm" variant="ghost" aria-label={t("moveDown")} disabled={busy} onClick={() => void run(() => lPost("/runs/move", { riderId: runs.riderId, day: runs.day, errandId: errand.id, direction: "down" }))}>↓</Button>
          </>
        ) : null}
        {!mine && can.update && errand.kind === "delivery" && !errand.codeResent && !["done", "cancelled"].includes(errand.status) ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const answer = await lPost<{ errand: Errand; otp: string | null; codeSentVia: "whatsapp" | "sms" | null }>(`/errands/${errand.id}/otp`);
                codeNotice(answer.errand.number, answer.otp, answer.codeSentVia);
              })
            }
          >
            {t("newCode")}
          </Button>
        ) : null}
        {!mine && can.update && !["done", "cancelled"].includes(errand.status) ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => lPost(`/errands/${errand.id}/cancel`, { reason: t("cancelReason") }))}>{t("cancel")}</Button>
        ) : null}
      </div>
    </li>
  );

  const riderColumns: RecordColumn[] = [
    { key: "rider", head: t("heads.rider"), icon: Bike, width: "minmax(0,1fr)" },
    { key: "phone", head: t("phone"), width: "10rem" },
    { key: "vehicle", head: t("vehicle"), width: "10rem" },
    { key: "branch", head: t("branch"), width: "10rem" },
    { key: "act", head: <span className="sr-only">{t("heads.act")}</span>, width: "auto" },
  ];

  return (
    <div className="space-y-4" data-testid="laundry-deliveries">
      <PagePrimary>
        {view === "day" && can.update ? (
          <Button onClick={() => setBooking({ kind: "delivery", job: null, customer: null, locationId: branches[0]?.id ?? "", addresses: [], addressId: "", from: "", to: "", riderId: "", charge: "", garments: null, garmentIds: [], note: "", cod: false })}>{t("book")}</Button>
        ) : null}
        {view === "riders" && can.manage ? <Button onClick={() => setRiderDraft({ id: null, staffId: "", locationId: "", phone: "", vehicle: "" })}>{t("addRider")}</Button> : null}
      </PagePrimary>
      <Tabs value={view} onValueChange={(next) => setView(next as View)}>
        <UnderlineTabsList>
          {can.update ? <UnderlineTabsTrigger value="day">{t("views.day")}</UnderlineTabsTrigger> : null}
          {can.rider || can.update ? <UnderlineTabsTrigger value="mine">{can.rider ? t("views.mine") : t("views.runs")}</UnderlineTabsTrigger> : null}
          {can.manage ? <UnderlineTabsTrigger value="riders">{t("views.riders")}</UnderlineTabsTrigger> : null}
          {can.update || can.cashInOut ? <UnderlineTabsTrigger value="cash">{t("views.cash")}</UnderlineTabsTrigger> : null}
        </UnderlineTabsList>
      </Tabs>
      {view !== "riders" && view !== "cash" ? (
      <FiltersBar>
        {view === "mine" && can.update ? (
          <NativeSelect aria-label={t("rider")} value={runRider} onChange={(event) => setRunRider(event.target.value)}>
            <option value="">{t("ownRuns")}</option>
            {riders.filter((rider) => rider.status === "active").map((rider) => <option key={rider.id} value={rider.id}>{rider.name}</option>)}
          </NativeSelect>
        ) : null}
        <FilterField id="laundry-day" label={t("day")} hideLabel><DateField id="laundry-day" value={day} onChange={setDay} /></FilterField>
      </FiltersBar>
      ) : null}

      {shownOtp ? (
        <div className="flex items-center justify-between rounded-control border border-status-info-line bg-status-info-soft p-3 text-small" data-testid="laundry-otp">
          <span>{t("otpShown", { number: shownOtp.number, otp: shownOtp.otp })}</span>
          <Button size="sm" variant="ghost" onClick={() => setShownOtp(null)}>{t("close")}</Button>
        </div>
      ) : null}

      {view === "day" ? (
        <section className="space-y-3">
          {errands && errands.length === 0 ? <EmptyState kind="empty" icon={<Truck />} title={t("empty")} description={t("emptyText")} /> : null}
          {errands && errands.length > 0 ? <ul className="divide-y overflow-hidden rounded-card border border-border bg-card shadow-card">{errands.map((errand) => errandRow(errand, false))}</ul> : null}
        </section>
      ) : null}

      {view === "mine" ? (
        runs ? (
          <section className="space-y-2" data-testid="laundry-run-list">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-small text-ink-3">
                {t("runCounts", { name: runs.riderName, todo: runs.counts.todo, done: runs.counts.done, failed: runs.counts.failed })}
                {runs.ordered ? ` · ${t("ordered")}` : ""}
              </p>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  printRunSheet(runs, {
                    title: t("sheet.title", { name: runs.riderName, day: runs.day }),
                    printedAt: new Date().toLocaleString(),
                    columns: { order: t("sheet.order"), window: t("sheet.window"), customer: t("sheet.customer"), address: t("sheet.address"), phone: t("sheet.phone"), job: t("sheet.job"), what: t("sheet.what"), cash: t("sheet.cash"), done: t("sheet.done") },
                    kinds: { pickup: t("kinds.pickup"), delivery: t("kinds.delivery") },
                    wholeJob: t("wholeJob"),
                    cod: t("cod"),
                  })
                }
              >
                {t("printSheet")}
              </Button>
            </div>
            {Number(runs.cash.held) > 0 ? (
              <p className={`text-small ${runs.cash.warnings.length > 0 ? "text-status-danger-ink" : "text-ink-3"}`} data-testid="laundry-rider-held">
                {t("cashHeld", { amount: money(runs.cash.held), hours: runs.cash.ageHours })}
                {runs.cash.warnings.length > 0 ? ` · ${runs.cash.warnings.map((warning) => t(`cashWarnings.${warning}`)).join(", ")}` : ""}
              </p>
            ) : null}
            {runs.errands.length > 0 ? <ul className="divide-y overflow-hidden rounded-card border border-border bg-card shadow-card">{runs.errands.map((errand) => errandRow(errand, true))}</ul> : null}
          </section>
        ) : (
          <EmptyState kind="empty" icon={<Bike />} title={t("notRider")} />
        )
      ) : null}

      {view === "cash" ? <RiderCashSection can={can} /> : null}

      {view === "riders" && can.manage ? (
        <section className="space-y-4">
          {riders.length === 0 ? (
            <EmptyState kind="empty" icon={<Bike />} title={t("noRiders")} description={t("noRidersText")} />
          ) : (
            <RecordList columns={riderColumns}>
              <RecordRows>
                {riders.map((rider) => (
                  <li key={rider.id} className={`${RECORD_ROW} ${rider.status === "archived" ? "text-ink-3" : ""}`}>
                    <RecordLead className="row-span-2 @3xl/records:row-span-1">
                      <span className="flex items-center gap-2 truncate text-body font-semibold text-ink">{rider.name}{rider.status === "archived" ? <Badge variant="neutral">{t("archived")}</Badge> : null}</span>
                      <RecordFold className="truncate text-caption">{[rider.phone, rider.vehicle, rider.locationName ?? t("everyBranch")].filter(Boolean).join(" · ")}</RecordFold>
                    </RecordLead>
                    <RecordCell>{rider.phone}</RecordCell>
                    <RecordCell>{rider.vehicle}</RecordCell>
                    <RecordCell>{rider.locationName ?? t("everyBranch")}</RecordCell>
                    <RecordEnd className="row-span-1 self-center @3xl/records:justify-end">
                      <Button size="sm" variant="ghost" onClick={() => setRiderDraft({ id: rider.id, staffId: rider.staffId, locationId: rider.locationId ?? "", phone: rider.phone ?? "", vehicle: rider.vehicle ?? "" })}>{t("edit")}</Button>
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => lPost(`/riders/${rider.id}/status`, { status: rider.status === "active" ? "archived" : "active" }))}>
                        {rider.status === "active" ? t("archive") : t("restore")}
                      </Button>
                    </RecordEnd>
                  </li>
                ))}
              </RecordRows>
            </RecordList>
          )}
        </section>
      ) : null}

      {riderDraft ? (
        <FormDialog
          size="sm"
          title={riderDraft.id ? t("edit") : t("addRider")}
          onClose={() => setRiderDraft(null)}
          testId="laundry-rider-form"
          foot={
            <>
              <Button variant="secondary" onClick={() => setRiderDraft(null)}>{t("cancel")}</Button>
              <Button
                disabled={busy || !riderDraft.staffId}
                onClick={() =>
                  void run(async () => {
                    const body = { staffId: riderDraft.staffId, locationId: riderDraft.locationId || null, phone: riderDraft.phone.trim() || null, vehicle: riderDraft.vehicle.trim() || null };
                    if (riderDraft.id) await lPut(`/riders/${riderDraft.id}`, body);
                    else await lPost("/riders", body);
                    setRiderDraft(null);
                  })
                }
              >
                {t("save")}
              </Button>
            </>
          }
        >
          <FormSection>
            <StaffSelect value={riderDraft.staffId} onChange={(staffId) => setRiderDraft({ ...riderDraft, staffId })} optionalLabel={t("chooseStaff")} />
            <FormField id="rider-branch" label={t("branch")}>
              <NativeSelect id="rider-branch" value={riderDraft.locationId} onChange={(event) => setRiderDraft({ ...riderDraft, locationId: event.target.value })}>
                <option value="">{t("everyBranch")}</option>
                {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
              </NativeSelect>
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="rider-phone" label={t("phone")}>
                <Input id="rider-phone" value={riderDraft.phone} onChange={(event) => setRiderDraft({ ...riderDraft, phone: event.target.value })} />
              </FormField>
              <FormField id="rider-vehicle" label={t("vehicle")}>
                <Input id="rider-vehicle" value={riderDraft.vehicle} onChange={(event) => setRiderDraft({ ...riderDraft, vehicle: event.target.value })} />
              </FormField>
            </div>
          </FormSection>
        </FormDialog>
      ) : null}

      {booking ? (
        <FormDialog
          size="lg"
          title={t("book")}
          onClose={() => setBooking(null)}
          testId="laundry-booking"
          foot={
            <>
              <Button variant="secondary" onClick={() => setBooking(null)}>{t("cancel")}</Button>
              <Button disabled={busy || !booking.addressId || !booking.from || !booking.to || (!booking.job && !booking.customer)} onClick={() => void book()}>{t("save")}</Button>
            </>
          }
        >
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="booking-kind" label={t("kind")}>
                <NativeSelect id="booking-kind" value={booking.kind} onChange={(event) => setBooking({ ...booking, kind: event.target.value as Booking["kind"] })}>
                  <option value="delivery">{t("kinds.delivery")}</option>
                  <option value="pickup">{t("kinds.pickup")}</option>
                </NativeSelect>
              </FormField>
              <FormField id="booking-job" label={t("findJob")}>
                <div className="flex gap-2">
                  <Input id="booking-job" value={jobTerm} onChange={(event) => setJobTerm(event.target.value)} onKeyDown={(event) => event.key === "Enter" && void findJobs(jobTerm.trim()).then(setJobHits).catch(() => setJobHits([]))} />
                  <Button variant="secondary" disabled={!jobTerm.trim()} onClick={() => void findJobs(jobTerm.trim()).then(setJobHits).catch(() => setJobHits([]))}>{t("find")}</Button>
                </div>
              </FormField>
            </div>
            {jobHits.length > 0 ? (
              <ul className="divide-y rounded-card border border-border">
                {jobHits.map((hit) => (
                  <li key={hit.id} className="flex items-center justify-between px-3 py-1.5 text-small">
                    <span>{hit.number} · {hit.customer.name} · {hit.title}</span>
                    <Button size="sm" variant="ghost" onClick={() => void pickJob(hit)}>{t("choose")}</Button>
                  </li>
                ))}
              </ul>
            ) : null}
            {booking.kind === "pickup" && !booking.job && can.createJobs ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <CustomerPicker value={booking.customer} onChange={(customer) => void pickCustomer(customer)} />
                <FormField id="booking-branch" label={t("branch")}>
                  <NativeSelect id="booking-branch" value={booking.locationId} onChange={(event) => setBooking({ ...booking, locationId: event.target.value })}>
                    {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                  </NativeSelect>
                </FormField>
              </div>
            ) : null}
            {booking.job ? <p className="text-small text-ink-2">{booking.job.number} · {booking.job.customer.name}</p> : null}
            {booking.job || booking.customer ? (
              <FormField id="booking-address" label={t("address")}>
                <NativeSelect id="booking-address" value={booking.addressId} onChange={(event) => setBooking({ ...booking, addressId: event.target.value })}>
                  {booking.addresses.length === 0 ? <option value="">{t("noAddress")}</option> : null}
                  {booking.addresses.map((address) => <option key={address.id} value={address.id}>{address.label}: {address.address}{address.area ? `, ${address.area}` : ""}</option>)}
                </NativeSelect>
              </FormField>
            ) : null}
          </FormSection>
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-2">
              <MomentField id="booking-from" label={t("from")} value={booking.from} onChange={(from) => setBooking({ ...booking, from })} />
              <MomentField id="booking-to" label={t("to")} value={booking.to} onChange={(to) => setBooking({ ...booking, to })} />
              <FormField id="booking-rider" label={t("rider")}>
                <NativeSelect id="booking-rider" value={booking.riderId} onChange={(event) => setBooking({ ...booking, riderId: event.target.value })}>
                  <option value="">{t("noRider")}</option>
                  {riders.filter((rider) => rider.status === "active").map((rider) => <option key={rider.id} value={rider.id}>{rider.name}</option>)}
                </NativeSelect>
              </FormField>
              <FormField id="booking-charge" label={t("chargeTyped")}>
                <Input id="booking-charge" inputMode="decimal" value={booking.charge} onChange={(event) => setBooking({ ...booking, charge: event.target.value })} />
              </FormField>
            </div>
          </FormSection>
          {booking.kind === "delivery" && booking.garments ? (
            <FormSection>
              <p className="text-small text-ink-3">{t("garmentsHelp")}</p>
              <ul className="flex flex-wrap gap-4 text-small">
                {booking.garments.garments
                  .filter((garment) => garment.status !== "delivered" && garment.status !== "void" && garment.status !== "lost")
                  .map((garment) => (
                    <li key={garment.id}>
                      <label className="flex items-center gap-2">
                        <Checkbox checked={booking.garmentIds.includes(garment.id)} onCheckedChange={(checked) => setBooking({ ...booking, garmentIds: checked ? [...booking.garmentIds, garment.id] : booking.garmentIds.filter((id) => id !== garment.id) })} />
                        {garment.number} {garment.kind}
                      </label>
                    </li>
                  ))}
              </ul>
            </FormSection>
          ) : null}
          <FormSection>
            {booking.kind === "delivery" && booking.garmentIds.length === 0 ? (
              <label className="flex items-center gap-2 text-small">
                <Checkbox checked={booking.cod} onCheckedChange={(checked) => setBooking({ ...booking, cod: checked })} />
                {t("codBooking")}
              </label>
            ) : null}
            <FormField id="booking-note" label={t("note")}>
              <Input id="booking-note" value={booking.note} onChange={(event) => setBooking({ ...booking, note: event.target.value })} />
            </FormField>
          </FormSection>
        </FormDialog>
      ) : null}
      {door ? (
        <FormDialog
          size="sm"
          title={`${door.errand.number} · ${door.errand.customerName}`}
          onClose={() => setDoor(null)}
          testId="laundry-door"
          foot={
            <>
              <Button variant="secondary" onClick={() => setDoor(null)}>{t("cancel")}</Button>
              <Button disabled={busy || (door.errand.kind === "delivery" ? (door.otp.length !== 4 && !door.signature) || (door.errand.cashOnDelivery && !door.cash) : !Number(door.count))} onClick={() => void finish()}>{t("confirm")}</Button>
            </>
          }
        >
          <FormSection>
            {door.errand.kind === "delivery" ? (
              <>
                <FormField id="door-otp" label={t("otp")} help={t("orSignature")}>
                  <Input id="door-otp" className="max-w-[10rem]" inputMode="numeric" maxLength={4} value={door.otp} onChange={(event) => setDoor({ ...door, otp: event.target.value.replace(/\D/g, "") })} />
                </FormField>
                {door.errand.cashOnDelivery ? (
                  <label className="flex items-center gap-2 text-small font-semibold">
                    <Checkbox checked={door.cash} onCheckedChange={(checked) => setDoor({ ...door, cash: checked })} />
                    {t("collectCash")}
                  </label>
                ) : null}
              </>
            ) : (
              <FormField id="door-count" label={t("garmentCount")}>
                <Input id="door-count" className="max-w-[10rem]" inputMode="numeric" value={door.count} onChange={(event) => setDoor({ ...door, count: event.target.value.replace(/\D/g, "") })} />
              </FormField>
            )}
            <FormField id="door-receiver" label={t("receiver")}>
              <Input id="door-receiver" value={door.receiver} onChange={(event) => setDoor({ ...door, receiver: event.target.value })} />
            </FormField>
            <SignaturePad label={t("signature")} value={door.signature} onChange={(signature) => setDoor({ ...door, signature })} />
          </FormSection>
        </FormDialog>
      ) : null}

      {failing ? (
        <FormDialog
          size="sm"
          title={t("failed")}
          onClose={() => setFailing(null)}
          testId="laundry-fail"
          foot={
            <>
              <Button variant="secondary" onClick={() => setFailing(null)}>{t("cancel")}</Button>
              <Button
                disabled={busy || (failing.reason === "other" && !failing.note.trim())}
                onClick={() =>
                  void run(async () => {
                    await lPost(`/errands/${failing.id}/fail`, { reason: failing.reason, note: failing.note.trim() || null });
                    setFailing(null);
                  })
                }
              >
                {t("recordFailed")}
              </Button>
            </>
          }
        >
          <FormSection>
            <FormField id="fail-reason" label={t("reason")}>
              <NativeSelect id="fail-reason" value={failing.reason} onChange={(event) => setFailing({ ...failing, reason: event.target.value })}>
                {LAUNDRY_FAIL_REASONS.map((reason) => <option key={reason} value={reason}>{t(`reasons.${reason}`)}</option>)}
              </NativeSelect>
            </FormField>
            <FormField id="fail-note" label={t("note")}>
              <Input id="fail-note" value={failing.note} onChange={(event) => setFailing({ ...failing, note: event.target.value })} />
            </FormField>
          </FormSection>
        </FormDialog>
      ) : null}
    </div>
  );
}

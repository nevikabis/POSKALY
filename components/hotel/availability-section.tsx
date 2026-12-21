"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FilterField, FiltersBar } from "@/components/common/filters-bar";
import { FormField } from "@/components/common/form-dialog";
import { BedDouble } from "@/components/icons/i/bed-double";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { addDays, hGet, hPost, num, SOURCES, todayDay, type Availability, type Reservation } from "@/lib/hotel/hotel-api";
import { fieldProblemsOf, moneyTyped, takesAgent } from "@/lib/hotel/hotel-booking-api";
import type { HotelCan } from "@/lib/hotel/hotel-sections";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { BookingPersonPicker, type PickedPerson } from "./booking-person-picker";
import { RoomCover } from "./pictures/room-cover";

/**
 * BT H1 Hotel (D-781): what is free for a stay (per room type: the fewest free on any night, the rooms free throughout,
 * each plan's price for the people asked) and the booking form: the booker, source, hold or confirmed, a group name, and
 * one line per room (by type, or a given room), each with its plan and people.
 *
 * HC lane C (D-812): the dates are checked by the field before a search and a change of them clears the last answer (L-07);
 * the booker is found in the guest register or among the customers at once, and a guest picked becomes the first room's
 * primary staying guest with their history shown (HC-10); a booking through an agent, an OTA or a company names it (HC-06);
 * a typed rate below 0 is refused, not turned positive (L-01); the server's field problems show by their field (L-02's plain
 * words).
 */

interface Line {
  key: number;
  roomTypeId: string;
  roomId: string;
  ratePlanId: string;
  adults: number;
  children: number;
  extraBeds: number;
  nightlyRate: string;
}

interface AgentOption {
  id: string;
  name: string;
  kind: string;
  status: string;
}

const count = (value: string, max: number) => Math.max(0, Math.min(max, Number(value.replace(/\D/g, "") || 0)));

/** The dates' problems by field (pure): a day each, not before today, the departure after the arrival. */
export function datesProblems(arrival: string, departure: string, today: string): Record<string, "required" | "past" | "afterArrival"> {
  const problems: Record<string, "required" | "past" | "afterArrival"> = {};
  if (!arrival) problems.arrival = "required";
  else if (arrival < today) problems.arrival = "past";
  if (!departure) problems.departure = "required";
  else if (arrival && departure <= arrival) problems.departure = "afterArrival";
  return problems;
}

export function AvailabilitySection({ branchId, can, onBooked }: { branchId: string; can: HotelCan; onBooked: (id: string) => void }) {
  const t = useTranslations("hotel.availability");
  const tc = useTranslations("hotel.bookingForm");
  const money = useCurrencyFormatter();
  const [arrival, setArrival] = useState(todayDay());
  const [departure, setDeparture] = useState(addDays(todayDay(), 1));
  const [adults, setAdults] = useState(2);
  const [children, setChildren] = useState(0);
  const [answer, setAnswer] = useState<Availability | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [person, setPerson] = useState<PickedPerson | null>(null);
  const [booker, setBooker] = useState({ name: "", phone: "", email: "" });
  const [details, setDetails] = useState({ status: "confirmed" as "hold" | "confirmed", source: "walk_in" as (typeof SOURCES)[number], sourceRef: "", groupName: "", specialRequests: "", agentId: "" });
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(() => `hb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

  useEffect(() => {
    if (!can.reserve) return;
    hGet<{ agents: AgentOption[] }>("/agents", {})
      .then((answerOf) => setAgents(answerOf.agents.filter((agent) => agent.status === "active")))
      .catch(() => setAgents([]));
  }, [can.reserve]);

  const customerId = person?.kind === "guest" ? (person.hit.guest.customer?.id ?? null) : person?.kind === "customer" ? person.customer.id : null;
  const guestId = person?.kind === "guest" ? person.hit.guest.id : null;

  // L-07: a change of the dates or people drops the last answer (its rooms and prices were for other dates).
  const changeDates = (next: { arrival?: string; departure?: string }) => {
    const nextArrival = next.arrival ?? arrival;
    let nextDeparture = next.departure ?? departure;
    if (next.arrival !== undefined && nextArrival && nextArrival >= nextDeparture) nextDeparture = addDays(nextArrival, 1);
    setArrival(nextArrival);
    setDeparture(nextDeparture);
    setAnswer(null);
    setLines([]);
    setErrors({});
  };

  const dateWords = (problem: "required" | "past" | "afterArrival") => tc(`dates.${problem}`);
  // B8 (posify): a departure on or before the arrival is said at its field as soon as it is typed, not only on Search.
  const liveDates: Record<string, string> = arrival && departure && departure <= arrival ? { departure: dateWords("afterArrival") } : {};
  const shownErrors: Record<string, string> = { ...liveDates, ...errors };

  const search = async () => {
    if (!branchId) return;
    const problems = datesProblems(arrival, departure, todayDay());
    if (Object.keys(problems).length) {
      setAnswer(null);
      setErrors(Object.fromEntries(Object.entries(problems).map(([field, problem]) => [field, dateWords(problem)])));
      return;
    }
    setErrors({});
    try {
      setAnswer(await hGet<Availability>("/availability", { locationId: branchId, arrival, departure, adults, children, bookerCustomerId: customerId ?? undefined }));
    } catch (error) {
      setAnswer(null);
      const fields = fieldProblemsOf(error);
      if (Object.keys(fields).length) setErrors(fields);
      else toast.error(describeApiError(error, t("loadFailed")));
    }
  };

  const addLine = (roomTypeId: string, roomId = "") => {
    const type = answer?.types.find((entry) => entry.roomType.id === roomTypeId);
    const plan = type?.plans.find((entry) => entry.isDefault) ?? type?.plans[0];
    setLines([...lines, { key: lines.reduce((top, line) => Math.max(top, line.key), 0) + 1, roomTypeId, roomId, ratePlanId: plan?.id ?? "", adults: Math.min(adults, type?.roomType.maxAdults ?? adults), children: Math.min(children, type?.roomType.maxChildren ?? children), extraBeds: 0, nightlyRate: "" }]);
  };

  const pick = (value: PickedPerson | null) => {
    setPerson(value);
    if (!value) return;
    if (value.kind === "guest") setBooker({ name: value.hit.guest.fullName, phone: value.hit.guest.phone ?? "", email: value.hit.guest.email ?? "" });
    else setBooker({ name: value.customer.name, phone: value.customer.phone ?? "", email: value.customer.email ?? "" });
  };

  const book = async () => {
    if (!answer || lines.length === 0) return;
    const lineProblems: Record<string, string> = {};
    lines.forEach((line, index) => {
      const typed = moneyTyped(line.nightlyRate);
      if (!typed.ok) lineProblems[`rooms.${index}.nightlyRate`] = tc(`rate.${typed.problem}`);
    });
    if (Object.keys(lineProblems).length) {
      setErrors(lineProblems);
      return;
    }
    setBusy(true);
    setErrors({});
    try {
      const made = await hPost<Reservation>("/reservations", {
        locationId: answer.locationId,
        arrival: answer.arrival,
        departure: answer.departure,
        status: details.status,
        source: details.source,
        sourceRef: details.sourceRef.trim() || null,
        agentId: takesAgent(details.source) && details.agentId ? details.agentId : null,
        bookerCustomerId: customerId,
        bookerName: booker.name.trim() || (person?.kind === "customer" ? person.customer.name : null),
        bookerPhone: booker.phone.trim() || null,
        bookerEmail: booker.email.trim() || null,
        groupName: details.groupName.trim() || null,
        specialRequests: details.specialRequests.trim() || null,
        rooms: lines.map((line, index) => ({
          roomTypeId: line.roomId ? null : line.roomTypeId,
          roomId: line.roomId || null,
          ratePlanId: line.ratePlanId || null,
          adults: line.adults,
          children: line.children,
          extraBeds: line.extraBeds,
          nightlyRate: line.nightlyRate.trim() ? line.nightlyRate.trim() : null,
          // HC-10: the guest picked is the first room's primary staying guest.
          guestId: index === 0 && guestId ? guestId : null,
        })),
        clientRequestId: requestKey,
      });
      toast.success(t("booked", { number: made.number }));
      setLines([]);
      setPerson(null);
      setBooker({ name: "", phone: "", email: "" });
      setRequestKey(`hb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
      await search();
      onBooked(made.id);
    } catch (error) {
      const fields = fieldProblemsOf(error);
      if (Object.keys(fields).length) setErrors(fields);
      toast.error(describeApiError(error, t("bookFailed")));
    } finally {
      setBusy(false);
    }
  };

  const problem = (field: string) => (shownErrors[field] ? <span className="block text-caption text-status-danger-ink" role="alert">{shownErrors[field]}</span> : null);

  if (!branchId) return <p className="text-small text-ink-3">{t("noBranch")}</p>;
  return (
    <div className="space-y-4" data-testid="hotel-availability">
      <FiltersBar>
        <FilterField id="hotel-arrival" label={t("arrival")}>
          <DateField id="hotel-arrival" invalid={Boolean(errors.arrival)} value={arrival} onChange={(value) => changeDates({ arrival: value })} />
        </FilterField>
        <FilterField id="hotel-departure" label={t("departure")}>
          <DateField id="hotel-departure" invalid={Boolean(shownErrors.departure)} value={departure} onChange={(value) => changeDates({ departure: value })} />
        </FilterField>
        <FilterField id="hotel-adults" label={t("adults")}>
          <Input id="hotel-adults" className="w-20 border-border-strong" inputMode="numeric" value={String(adults)} onChange={(event) => { setAdults(Math.max(1, count(event.target.value, 20))); setAnswer(null); setLines([]); }} />
        </FilterField>
        <FilterField id="hotel-children" label={t("children")}>
          <Input id="hotel-children" className="w-20 border-border-strong" inputMode="numeric" value={String(children)} onChange={(event) => { setChildren(count(event.target.value, 20)); setAnswer(null); setLines([]); }} />
        </FilterField>
        <Button onClick={() => void search()}>{t("search")}</Button>
      </FiltersBar>
      {problem("arrival")}
      {problem("departure")}
      {problem("adults")}
      {problem("children")}
      <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
        <section className="min-w-0 space-y-3">
          {!answer ? <EmptyState kind="empty" icon={<BedDouble />} title={t("searchTitle")} description={t("searchText")} /> : null}
          {answer && answer.types.length === 0 ? <EmptyState kind="empty" icon={<BedDouble />} title={t("noRooms")} /> : null}
          {answer && answer.types.length > 0 ? (
            <ul className="divide-y divide-border rounded-card border border-border bg-card text-small shadow-card">
              {answer.types.map((type) => (
                <li key={type.roomType.id} className="space-y-2 px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <RoomCover pictures={type.roomType.imageUrls} name={type.roomType.name} size="small" />
                    <span className="min-w-0 flex-1">
                      <span className="text-body font-semibold text-ink">{type.roomType.name}</span>
                      <span className="text-ink-2"> · {t("freeOf", { free: type.free, rooms: type.roomCount })}</span>
                      {!type.fits ? <Badge className="ms-2" variant="warning">{t("tooMany")}</Badge> : null}
                    </span>
                    {can.reserve && type.free > lines.filter((line) => line.roomTypeId === type.roomType.id && !line.roomId).length ? <Button variant="secondary" onClick={() => addLine(type.roomType.id)}>{t("addByType")}</Button> : null}
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-ink-2">
                    {type.plans.map((plan) => <span key={plan.id} className="rounded-control border border-border px-2 py-0.5">{plan.name} · {t(`meals.${plan.mealPlan}`)} · {money(num(plan.total))}</span>)}
                    {type.plans.length === 0 ? <span className="text-ink-3">{t("noPlan")}</span> : null}
                  </div>
                  {type.freeRooms.length ? (
                    <div className="flex flex-wrap gap-1.5">
                      {type.freeRooms.map((room) => (
                        <button key={room.id} type="button" disabled={!can.reserve || lines.some((line) => line.roomId === room.id)} className="rounded-control border border-border-strong px-2 py-0.5 hover:bg-subtle focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50" onClick={() => addLine(type.roomType.id, room.id)}>
                          {room.number}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {/* L-08: a room vacant now (its guest left today) may still be taken tonight: the free count is tonight's. */}
                  {/* B17 (posify): a room out of order is closed, not taken: said apart. */}
                  {type.roomCount - type.free - (type.outOfOrder ?? 0) > 0 ? <p className="text-caption text-ink-3">{tc("takenTonight", { taken: type.roomCount - type.free - (type.outOfOrder ?? 0) })}</p> : null}
                  {type.outOfOrder ? <p className="text-caption text-ink-3">{tc("outOfOrderNights", { count: type.outOfOrder })}</p> : null}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
        {answer && can.reserve ? (
          <section className="min-w-0 space-y-4 rounded-card border border-border bg-card p-4 text-small shadow-card" data-testid="hotel-new-booking">
            <h2 className="text-body font-semibold text-ink">{t("newBooking", { arrival: answer.arrival, departure: answer.departure, nights: answer.nights.length })}</h2>
            {lines.length === 0 ? <p className="text-ink-3">{t("pickRooms")}</p> : null}
            {lines.map((line, index) => {
              const type = answer.types.find((entry) => entry.roomType.id === line.roomTypeId);
              const set = (patch: Partial<Line>) => setLines(lines.map((entry) => (entry.key === line.key ? { ...entry, ...patch } : entry)));
              return (
                <div key={line.key} className="space-y-2 border-b border-border pb-4">
                  <div className="flex items-center justify-between gap-2">
                    <RoomCover
                      key={line.roomId || line.roomTypeId}
                      pictures={[...new Set([...(type?.freeRooms.find((room) => room.id === line.roomId)?.imageUrls ?? []), ...(type?.roomType.imageUrls ?? [])])]}
                      name={type?.roomType.name ?? ""}
                      size="small"
                    />
                    <span className="min-w-0 flex-1 font-semibold text-ink">{type?.roomType.name}{line.roomId ? ` · ${type?.freeRooms.find((room) => room.id === line.roomId)?.number ?? ""}` : ` · ${t("anyRoom")}`}</span>
                    <Button variant="ghost" onClick={() => setLines(lines.filter((entry) => entry.key !== line.key))}>{t("remove")}</Button>
                  </div>
                  <NativeSelect aria-label={t("plan")} value={line.ratePlanId} onChange={(event) => set({ ratePlanId: event.target.value })}>
                    <option value="">{t("noPlanPicked")}</option>
                    {(type?.plans ?? []).map((plan) => <option key={plan.id} value={plan.id}>{plan.name} · {money(num(plan.total))}</option>)}
                  </NativeSelect>
                  <div className="flex flex-wrap gap-2">
                    <Input className="w-24" aria-label={t("adults")} placeholder={t("adults")} inputMode="numeric" value={String(line.adults)} onChange={(event) => set({ adults: Math.max(1, count(event.target.value, 20)) })} />
                    <Input className="w-24" aria-label={t("children")} placeholder={t("children")} inputMode="numeric" value={String(line.children)} onChange={(event) => set({ children: count(event.target.value, 20) })} />
                    {type && type.roomType.maxExtraBeds > 0 ? <Input className="w-28" aria-label={t("extraBeds")} placeholder={t("extraBeds")} inputMode="numeric" value={String(line.extraBeds)} onChange={(event) => set({ extraBeds: count(event.target.value, type.roomType.maxExtraBeds) })} /> : null}
                    {can.rateOverride ? <Input className="w-32" aria-label={t("nightlyRate")} aria-invalid={Boolean(errors[`rooms.${index}.nightlyRate`])} placeholder={t("nightlyRate")} inputMode="decimal" value={line.nightlyRate} onChange={(event) => set({ nightlyRate: event.target.value })} /> : null}
                  </div>
                  {problem(`rooms.${index}.nightlyRate`)}
                  {problem(`rooms.${index}.adults`)}
                  {problem(`rooms.${index}.roomId`)}
                  {problem(`rooms.${index}.roomTypeId`)}
                </div>
              );
            })}
            <BookingPersonPicker value={person} onChange={pick} />
            <FormField id="hotel-booker-name" label={t("bookerName")} error={errors.bookerName}>
              <Input id="hotel-booker-name" value={booker.name} onChange={(event) => setBooker({ ...booker, name: event.target.value })} />
            </FormField>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField id="hotel-booker-phone" label={t("bookerPhone")}>
                <Input id="hotel-booker-phone" value={booker.phone} onChange={(event) => setBooker({ ...booker, phone: event.target.value })} />
              </FormField>
              <FormField id="hotel-booker-email" label={t("bookerEmail")}>
                <Input id="hotel-booker-email" value={booker.email} onChange={(event) => setBooker({ ...booker, email: event.target.value })} />
              </FormField>
              <FormField id="hotel-source" label={t("source")}>
                <NativeSelect id="hotel-source" value={details.source} onChange={(event) => setDetails({ ...details, source: event.target.value as (typeof SOURCES)[number] })}>
                  {SOURCES.map((value) => <option key={value} value={value}>{t(`sources.${value}`)}</option>)}
                </NativeSelect>
              </FormField>
              <FormField id="hotel-source-ref" label={t("sourceRef")}>
                <Input id="hotel-source-ref" value={details.sourceRef} onChange={(event) => setDetails({ ...details, sourceRef: event.target.value })} />
              </FormField>
            </div>
            {takesAgent(details.source) ? (
              <FormField id="hotel-booking-agent" label={tc("agent")} error={errors.agentId} help={agents.length === 0 ? tc("noAgents") : undefined}>
                <NativeSelect id="hotel-booking-agent" data-testid="hotel-booking-agent" value={details.agentId} onChange={(event) => setDetails({ ...details, agentId: event.target.value })}>
                  <option value="">{tc("noAgent")}</option>
                  {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                </NativeSelect>
              </FormField>
            ) : null}
            <FormField id="hotel-group-name" label={t("groupName")}>
              <Input id="hotel-group-name" value={details.groupName} onChange={(event) => setDetails({ ...details, groupName: event.target.value })} />
            </FormField>
            <FormField id="hotel-requests" label={t("requests")}>
              <Textarea id="hotel-requests" value={details.specialRequests} onChange={(event) => setDetails({ ...details, specialRequests: event.target.value })} />
            </FormField>
            <FormField id="hotel-booking-status" label={t("status")} help={details.status === "hold" ? tc("holdNoAdvance") : undefined}>
              <NativeSelect id="hotel-booking-status" value={details.status} onChange={(event) => setDetails({ ...details, status: event.target.value as "hold" | "confirmed" })}>
                <option value="confirmed">{t("confirmed")}</option>
                <option value="hold">{t("hold")}</option>
              </NativeSelect>
            </FormField>
            <div className="flex justify-end border-t border-border pt-4">
              <Button disabled={busy || lines.length === 0 || (!person && !booker.name.trim())} onClick={() => void book()}>{t("book", { count: lines.length })}</Button>
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { PagePrimary } from "@/components/common/section-page";
import { EmptyState } from "@/components/common/empty-state";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { CalendarDays } from "@/components/icons/i/calendar-days";
import type { PickedCustomer } from "@/components/jobs/job-pickers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { gymGet, gymPost, num, useBranches, type GymEvent } from "@/lib/gym/gym-api";
import type { GymCan } from "./gym-page";
import { CustomerField, DialogActions } from "./gym-ui";

/**
 * BT G Gym & Club (D-779, 09 row 5): events: the list (places left), setting one up (kind, code for its tickets, start,
 * branch, capacity, member and guest fees, the ticket product), and an event's door list: register a member or a guest
 * (a ticket no. given), take a ticket's payment by naming the till's sale, mark attended or no-show, cancel.
 */

const KINDS = ["tournament", "class", "social", "seminar", "trip", "other"] as const;

export function EventsSection({ can }: { can: GymCan }) {
  const t = useTranslations("gym.events");
  const money = useCurrencyFormatter();
  const branches = useBranches();
  const [events, setEvents] = useState<GymEvent[] | null>(null);
  const [draft, setDraft] = useState<{ name: string; kind: string; code: string; startsAt: string; capacity: string; memberFee: string; guestFee: string; ticketProductId: string; locationId: string } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setEvents((await gymGet<{ events: GymEvent[] }>("/club/events", { status: "all" })).events);
    } catch (error) {
      setEvents([]);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [t]);
  useEffect(() => void load(), [load]);

  const create = async () => {
    if (!draft) return;
    try {
      await gymPost("/club/events", {
        name: draft.name,
        kind: draft.kind,
        code: draft.code,
        startsAt: new Date(draft.startsAt).toISOString(),
        locationId: draft.locationId || branches[0]?.id,
        capacity: Number(draft.capacity) || 1,
        memberFee: draft.memberFee || 0,
        guestFee: draft.guestFee.trim() ? draft.guestFee : null,
        ticketProductId: draft.ticketProductId.trim() || null,
      });
      setDraft(null);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  const columns: RecordColumn[] = [
    { key: "name", head: t("name"), icon: CalendarDays, width: "minmax(0,1.4fr)" },
    { key: "startsAt", head: t("startsAt"), width: "12rem" },
    { key: "places", head: t("places"), width: "9rem", end: true },
    { key: "fees", head: t("fees"), width: "11rem", end: true },
    { key: "open", width: "7rem" },
  ];
  const [startDay = "", startTime = ""] = draft?.startsAt.split("T") ?? [];

  return (
    <section className="space-y-3" data-testid="gym-events">
      <PagePrimary>{can.club && !draft ? <Button onClick={() => setDraft({ name: "", kind: "tournament", code: "", startsAt: "", capacity: "50", memberFee: "0", guestFee: "", ticketProductId: "", locationId: "" })}>{t("add")}</Button> : null}</PagePrimary>

      {events && events.length === 0 ? (
        <EmptyState kind="empty" icon={<CalendarDays />} title={t("empty")} />
      ) : (
        <RecordList columns={columns} aria-busy={!events}>
          {events ? (
            <RecordRows>
              {events.map((row) => (
                <li key={row.id}>
                  <div className={RECORD_ROW}>
                    <RecordLead>
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-body font-semibold text-ink">{row.name}</span>
                        <span className="shrink-0 text-ink-3">{row.code} · {t(`kinds.${row.kind}`)}</span>
                        {row.status !== "open" ? <Badge>{t(`statuses.${row.status}`)}</Badge> : null}
                      </span>
                      <RecordFold className="truncate text-caption">{new Date(row.startsAt).toLocaleString()} · {t("placesLine", { taken: row.registeredCount, capacity: row.capacity })}</RecordFold>
                    </RecordLead>
                    <RecordCell className="text-body text-ink-2">{new Date(row.startsAt).toLocaleString()}</RecordCell>
                    <RecordCell end className="text-body text-ink-2">{t("placesLine", { taken: row.registeredCount, capacity: row.capacity })}</RecordCell>
                    <RecordCell end className="text-body text-ink">{money(num(row.memberFee))} / {row.guestFee === null ? t("membersOnly") : money(num(row.guestFee))}</RecordCell>
                    <RecordEnd><Button size="sm" variant="secondary" onClick={() => setOpenId(row.id)}>{t("open")}</Button></RecordEnd>
                  </div>
                </li>
              ))}
            </RecordRows>
          ) : <RecordLoading rows={4} />}
        </RecordList>
      )}

      {draft ? (
        <FormDialog
          size="lg"
          testId="gym-event-form"
          title={t("add")}
          onClose={() => setDraft(null)}
          foot={<DialogActions cancel={t("cancel")} verb={t("save")} onCancel={() => setDraft(null)} disabled={!draft.name.trim() || !draft.code.trim() || draft.startsAt.length < 16} onConfirm={() => void create()} />}
        >
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="gym-event-name" label={t("name")} className="sm:col-span-2"><Input id="gym-event-name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></FormField>
              <FormField id="gym-event-kind" label={t("kind")}>
                <NativeSelect id="gym-event-kind" value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value })}>
                  {KINDS.map((value) => <option key={value} value={value}>{t(`kinds.${value}`)}</option>)}
                </NativeSelect>
              </FormField>
              <FormField id="gym-event-code" label={t("code")}><Input id="gym-event-code" value={draft.code} onChange={(event) => setDraft({ ...draft, code: event.target.value.toUpperCase() })} /></FormField>
              <FormField id="gym-event-day" label={t("startsAt")}><DateField id="gym-event-day" value={startDay} onChange={(value) => setDraft({ ...draft, startsAt: value ? `${value}T${startTime || "09:00"}` : "" })} /></FormField>
              <FormField id="gym-event-time" label={t("startTime")}><Input id="gym-event-time" type="time" disabled={!startDay} value={startTime} onChange={(event) => setDraft({ ...draft, startsAt: `${startDay}T${event.target.value}` })} /></FormField>
              <FormField id="gym-event-capacity" label={t("capacity")}><Input id="gym-event-capacity" inputMode="numeric" value={draft.capacity} onChange={(event) => setDraft({ ...draft, capacity: event.target.value.replace(/\D/g, "") })} /></FormField>
              {branches.length > 1 ? (
                <FormField id="gym-event-branch" label={t("branch")}>
                  <NativeSelect id="gym-event-branch" value={draft.locationId || branches[0]?.id || ""} onChange={(event) => setDraft({ ...draft, locationId: event.target.value })}>
                    {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                  </NativeSelect>
                </FormField>
              ) : null}
              <FormField id="gym-event-member-fee" label={t("memberFee")}><Input id="gym-event-member-fee" inputMode="decimal" value={draft.memberFee} onChange={(event) => setDraft({ ...draft, memberFee: event.target.value.replace(/[^\d.]/g, "") })} /></FormField>
              <FormField id="gym-event-guest-fee" label={t("guestFee")}><Input id="gym-event-guest-fee" inputMode="decimal" value={draft.guestFee} onChange={(event) => setDraft({ ...draft, guestFee: event.target.value.replace(/[^\d.]/g, "") })} /></FormField>
              <FormField id="gym-event-product" label={t("ticketProduct")} className="sm:col-span-2">
                <Input id="gym-event-product" value={draft.ticketProductId} onChange={(event) => setDraft({ ...draft, ticketProductId: event.target.value.trim() })} />
                {/* Gym & Club fixes (F24): optional; with a fee and none picked, the event makes its own ticket product. */}
                <p className="text-caption text-ink-3">{t("ticketProductHelp")}</p>
              </FormField>
            </div>
          </FormSection>
        </FormDialog>
      ) : null}

      {openId ? <EventDoor id={openId} can={can} onChanged={load} onClose={() => setOpenId(null)} /> : null}
    </section>
  );
}

function EventDoor({ id, can, onChanged, onClose }: { id: string; can: GymCan; onChanged: () => Promise<void>; onClose: () => void }) {
  const t = useTranslations("gym.events");
  const money = useCurrencyFormatter();
  const [event, setEvent] = useState<GymEvent | null>(null);
  const [member, setMember] = useState<PickedCustomer | null>(null);
  const [guest, setGuest] = useState("");
  const [paying, setPaying] = useState<{ id: string; saleId: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setEvent(await gymGet<GymEvent>(`/club/events/${id}`));
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [id, t]);
  useEffect(() => void load(), [load]);

  const act = async (run: () => Promise<unknown>) => {
    try {
      await run();
      setPaying(null);
      await load();
      await onChanged();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  if (!event) return null;
  // Gym & Club fixes (F25): a full event's desk puts people on its waiting list.
  const full = event.placesLeft <= 0;
  const columns: RecordColumn[] = [
    { key: "ticket", head: t("ticket"), width: "8rem" },
    { key: "who", head: t("who"), width: "minmax(0,1fr)" },
    { key: "fee", head: t("fee"), width: "9rem", end: true },
    { key: "status", head: t("status"), width: "9rem" },
    { key: "actions", width: "minmax(0,1.6fr)" },
  ];
  return (
    <FormDialog
      size="xl"
      testId="gym-event-door"
      title={event.name}
      description={t("placesLeft", { left: event.placesLeft })}
      onClose={onClose}
      footStart={
        can.club ? (
          <NativeSelect aria-label={t("status")} value={event.status} onChange={(change) => void act(() => gymPost(`/club/events/${id}/status`, { status: change.target.value }))}>
            {(["open", "closed", "cancelled", "done"] as const).map((value) => <option key={value} value={value}>{t(`statuses.${value}`)}</option>)}
          </NativeSelect>
        ) : null
      }
      foot={<Button type="button" variant="secondary" onClick={onClose}>{t("close")}</Button>}
    >
      {can.club && event.status === "open" ? (
        <FormSection>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <CustomerField value={member} onChange={setMember} />
              <Button size="sm" disabled={!member} onClick={() => void act(async () => { await gymPost(`/club/events/${id}/registrations`, { customerId: member!.id, ...(full ? { waitlist: true } : {}) }); setMember(null); })}>{full ? t("waitlistMember") : t("registerMember")}</Button>
            </div>
            {event.guestFee !== null ? (
              <div className="space-y-2">
                <FormField id="gym-event-guest-name" label={t("guestName")}><Input id="gym-event-guest-name" value={guest} onChange={(change) => setGuest(change.target.value)} /></FormField>
                <Button size="sm" variant="secondary" disabled={!guest.trim()} onClick={() => void act(async () => { await gymPost(`/club/events/${id}/registrations`, { guestName: guest, ...(full ? { waitlist: true } : {}) }); setGuest(""); })}>{full ? t("waitlistGuest") : t("registerGuest")}</Button>
              </div>
            ) : null}
          </div>
        </FormSection>
      ) : null}
      <FormSection>
        <RecordList columns={columns}>
          <RecordRows>
            {(event.registrations ?? []).map((row) => (
              <li key={row.id}>
                <div className={RECORD_ROW}>
                  <RecordLead>
                    <span className="block truncate text-body font-semibold text-ink">{row.ticketNo}</span>
                    <RecordFold className="truncate text-caption">{row.customer?.name ?? row.guestName} · {t(`registrationStatuses.${row.status}`)}</RecordFold>
                  </RecordLead>
                  <RecordCell className="text-body text-ink">{row.customer?.name ?? row.guestName}</RecordCell>
                  <RecordCell end className="text-body text-ink-2">{money(num(row.fee))} {!row.paid ? <Badge variant="warning">{t("due")}</Badge> : null}</RecordCell>
                  <RecordCell className="text-body text-ink-2">{t(`registrationStatuses.${row.status}`)}</RecordCell>
                  <RecordEnd>
                    {can.club && row.status !== "cancelled" ? (
                      <span className="flex flex-wrap items-center justify-end gap-1">
                        {!row.paid && row.status !== "waitlisted" ? (
                          paying?.id === row.id ? (
                            <>
                              <Input className="h-8 w-56" aria-label={t("saleId")} placeholder={t("saleId")} value={paying.saleId} onChange={(change) => setPaying({ ...paying, saleId: change.target.value.trim() })} />
                              <Button size="sm" disabled={!/^[0-9a-f]{24}$/i.test(paying.saleId)} onClick={() => void act(() => gymPost(`/club/registrations/${row.id}/pay`, { saleId: paying.saleId }))}>{t("paid")}</Button>
                            </>
                          ) : (
                            <Button size="sm" variant="secondary" onClick={() => setPaying({ id: row.id, saleId: "" })}>{t("pay")}</Button>
                          )
                        ) : null}
                        {row.status !== "attended" && row.status !== "waitlisted" ? <Button size="sm" onClick={() => void act(() => gymPost(`/club/registrations/${row.id}/attendance`, { status: "attended" }))}>{t("attended")}</Button> : null}
                        {row.status === "registered" ? <Button size="sm" variant="quiet" onClick={() => void act(() => gymPost(`/club/registrations/${row.id}/attendance`, { status: "no_show" }))}>{t("noShow")}</Button> : null}
                        <Button size="sm" variant="quiet" onClick={() => void act(() => gymPost(`/club/registrations/${row.id}/cancel`))}>{t("cancel")}</Button>
                      </span>
                    ) : null}
                  </RecordEnd>
                </div>
              </li>
            ))}
          </RecordRows>
        </RecordList>
      </FormSection>
    </FormDialog>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { PageHeader } from "@/components/common/page-header";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { closeFormProblem, num, PAID_WITH, PRIORITIES, toneOf, windowText, type AssetMaintenance, type PaidWith, type Priority, type Ticket } from "@/lib/asset-maintenance/maintenance-view";

interface TicketDraft {
  title: string;
  problem: string;
  priority: Priority;
  /** BT H3 (D-785): a member of staff from the picker, or an outside name typed. */
  technicianId: string;
  technicianName: string;
  takeDown: boolean;
}

interface WarrantyDraft {
  provider: string;
  startsOn: string;
  endsOn: string;
  terms: string;
  reference: string;
}

interface CloseDraft {
  ticketId: string;
  cost: string;
  paidWith: PaidWith | "";
  vendorName: string;
  closeNote: string;
}

const isoOrNull = (value: string): string | null => (value ? new Date(value).toISOString() : null);

/**
 * BT Wave 1 Lane S (D-778): one asset's maintenance, at `/inventory/maintenance/[assetId]`: whether it is in use now, the
 * appointments resource it belongs to (its downtime blocks that resource), its tickets (open, close with the cost and how it
 * was paid, reopen, cancel), its planned service (every N days; pause, resume, end; a ticket from it) and its downtime (take it
 * out of use now or for a window, end, cancel). The cost posts to the books after the save, through the accounting job.
 *
 * BT Wave 2 Lane H3 (D-785): the technician picked from the staff (or an outside name typed), the asset's warranty (a ticket
 * under warranty says so), and what a downtime found in its way (bookings already made, a hotel room kept in service).
 */
export function AssetMaintenancePage({ assetId, canEdit }: { assetId: string; canEdit: boolean }) {
  const t = useFallbackTranslator(useTranslations());
  const [data, setData] = useState<AssetMaintenance | null>(null);
  const [resources, setResources] = useState<Array<{ id: string; name: string }>>([]);
  const [resourceId, setResourceId] = useState("");
  const [ticket, setTicket] = useState<TicketDraft | null>(null);
  const [closing, setClosing] = useState<CloseDraft | null>(null);
  const [plan, setPlan] = useState<{ title: string; everyDays: string; startDay: string } | null>(null);
  const [downtime, setDowntime] = useState<{ reason: string; from: string; until: string } | null>(null);
  const [technicians, setTechnicians] = useState<Array<{ id: string; name: string }>>([]);
  const [warranty, setWarranty] = useState<WarrantyDraft | null>(null);

  const load = useCallback(async () => {
    try {
      const answer = (await native(api.GET("/api/asset-maintenance/assets/{assetId}", { params: { path: { assetId } } }))) as AssetMaintenance;
      setData(answer);
      setResourceId(answer.link?.resourceId ?? "");
    } catch (error) {
      toast.error(describeApiError(error, t("btgs.maintenance.loadFailed", "Maintenance could not be loaded")));
    }
  }, [assetId, t]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!canEdit) return;
    native(api.GET("/api/appointments/resources", {}))
      .then((answer) => setResources(((answer as { items: Array<{ id: string; name: string }> }).items ?? []).map((row) => ({ id: row.id, name: row.name }))))
      .catch(() => setResources([]));
    native(api.GET("/api/asset-maintenance/technicians", {} as never))
      .then((answer) => setTechnicians((answer as { technicians: Array<{ id: string; name: string }> }).technicians ?? []))
      .catch(() => setTechnicians([]));
  }, [canEdit]);

  const run = async (call: () => Promise<unknown>, done?: () => void) => {
    try {
      await call();
      done?.();
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("btgs.maintenance.saveFailed", "It could not be saved")));
    }
  };

  if (!data) return <Skeleton className="mx-auto mt-6 h-60 w-full max-w-[1100px]" />;
  const writable = canEdit && data.asset.status === "active";

  const closeTicket = () => {
    if (!closing) return;
    const problem = closeFormProblem(closing.cost, closing.paidWith);
    if (problem) {
      toast.error(problem === "cost" ? t("btgs.maintenance.costProblem", "The cost is 0 or more") : t("btgs.maintenance.paidWithProblem", "Say how it was paid"));
      return;
    }
    const cost = Number(closing.cost.trim() === "" ? "0" : closing.cost);
    void run(
      () => native(api.POST("/api/asset-maintenance/tickets/{ticketId}/close", { params: { path: { ticketId: closing.ticketId } }, body: { cost, paidWith: cost > 0 ? closing.paidWith : null, vendorName: closing.vendorName.trim() || null, closeNote: closing.closeNote.trim() || null } as never })),
      () => setClosing(null),
    );
  };

  const ticketActions = (row: Ticket) => (
    <span className="flex flex-wrap gap-1">
      {writable && row.can.close ? <Button size="sm" variant="outline" onClick={() => setClosing({ ticketId: row.id, cost: "", paidWith: "", vendorName: "", closeNote: "" })}>{t("btgs.maintenance.close", "Close")}</Button> : null}
      {writable && row.can.reopen ? (
        <Button size="sm" variant="ghost" onClick={() => { const reason = window.prompt(t("btgs.maintenance.reopenWhy", "Why reopen it?")); if (reason !== null) void run(() => native(api.POST("/api/asset-maintenance/tickets/{ticketId}/reopen", { params: { path: { ticketId: row.id } }, body: { reason: reason || null } as never }))); }}>
          {t("btgs.maintenance.reopen", "Reopen")}
        </Button>
      ) : null}
      {writable && row.can.cancel ? (
        <Button size="sm" variant="ghost" onClick={() => { const reason = window.prompt(t("btgs.maintenance.cancelWhy", "Why cancel it?")); if (reason !== null) void run(() => native(api.POST("/api/asset-maintenance/tickets/{ticketId}/cancel", { params: { path: { ticketId: row.id } }, body: { reason: reason || null } as never }))); }}>
          {t("btgs.common.cancel", "Cancel")}
        </Button>
      ) : null}
    </span>
  );

  return (
    <div className="mx-auto w-full max-w-[1100px] space-y-6 px-4 py-6 sm:px-6" data-testid="asset-maintenance-page">
      <PageHeader
        title={data.asset.name}
        count={data.asset.number}
        status={<Badge variant={data.available ? "success" : "danger"}>{data.available ? t("btgs.maintenance.inUse", "In use") : t("btgs.maintenance.down", "Down")}</Badge>}
        description={<Link className="hover:underline" href="/inventory/maintenance">{t("btgs.maintenance.back", "All equipment")}</Link>}
      />
      {data.asset.status !== "active" ? <p className="text-sm text-ink-3">{t("btgs.maintenance.notActive", "This asset is {status}: it is not maintained any more.", { status: data.asset.status })}</p> : null}

      <section className="space-y-2 rounded-md border border-line p-3" data-testid="asset-resource">
        <h2 className="text-sm font-semibold">{t("btgs.maintenance.resource", "Booking resource")}</h2>
        <p className="text-sm text-ink-3">{t("btgs.maintenance.resourceHelp", "While this equipment is down, the room or resource it belongs to cannot be booked.")}</p>
        {writable ? (
          <div className="flex flex-wrap gap-2">
            <NativeSelect aria-label={t("btgs.maintenance.resource", "Booking resource")} value={resourceId} onChange={(event) => setResourceId(event.target.value)}>
              <option value="">{t("btgs.maintenance.noResource", "None")}</option>
              {resources.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
            </NativeSelect>
            <Button size="sm" disabled={(data.link?.resourceId ?? "") === resourceId} onClick={() => void run(() => native(api.PUT("/api/asset-maintenance/assets/{assetId}/resource", { params: { path: { assetId } }, body: { resourceId: resourceId || null } as never })))}>
              {t("btgs.common.save", "Save")}
            </Button>
          </div>
        ) : (
          <p className="text-sm">{data.link?.resourceName ?? t("btgs.maintenance.noResource", "None")}</p>
        )}
      </section>

      <section className="space-y-2 rounded-md border border-line p-3" data-testid="asset-warranty">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">{t("btgs.maintenance.warranty", "Warranty")}</h2>
          {writable && !warranty ? (
            <Button size="sm" variant="outline" onClick={() => setWarranty({ provider: data.warranty?.provider ?? "", startsOn: data.warranty?.startsOn ?? "", endsOn: data.warranty?.endsOn ?? "", terms: data.warranty?.terms ?? "", reference: data.warranty?.reference ?? "" })}>
              {data.warranty ? t("btgs.maintenance.warrantyChange", "Change") : t("btgs.maintenance.warrantyAdd", "Add a warranty")}
            </Button>
          ) : null}
        </div>
        {data.warranty ? (
          <p className="text-sm">
            {t("btgs.maintenance.warrantyLine", "{provider}, {from} to {to}", { provider: data.warranty.provider, from: data.warranty.startsOn, to: data.warranty.endsOn })}{" "}
            <Badge variant={data.warranty.state === "covered" ? "success" : "neutral"}>
              {data.warranty.state === "covered" ? t("btgs.maintenance.warrantyCovered", "Covered") : data.warranty.state === "expired" ? t("btgs.maintenance.warrantyExpired", "Ended") : t("btgs.maintenance.warrantyNotStarted", "Not started")}
            </Badge>
            {data.warranty.terms ? <span className="block text-ink-3">{data.warranty.terms}</span> : null}
          </p>
        ) : (
          <p className="text-sm text-ink-3">{t("btgs.maintenance.noWarranty", "No warranty recorded.")}</p>
        )}
        {warranty ? (
          <div className="grid gap-2 sm:grid-cols-3" data-testid="warranty-form">
            <Input aria-label={t("btgs.maintenance.warrantyProvider", "Given by")} placeholder={t("btgs.maintenance.warrantyProvider", "Given by")} value={warranty.provider} onChange={(event) => setWarranty({ ...warranty, provider: event.target.value })} />
            <Input type="date" aria-label={t("btgs.maintenance.warrantyFrom", "First day")} value={warranty.startsOn} onChange={(event) => setWarranty({ ...warranty, startsOn: event.target.value })} />
            <Input type="date" aria-label={t("btgs.maintenance.warrantyTo", "Last day")} value={warranty.endsOn} onChange={(event) => setWarranty({ ...warranty, endsOn: event.target.value })} />
            <Input className="sm:col-span-2" aria-label={t("btgs.maintenance.warrantyTerms", "Terms")} placeholder={t("btgs.maintenance.warrantyTerms", "Terms")} value={warranty.terms} onChange={(event) => setWarranty({ ...warranty, terms: event.target.value })} />
            <Input aria-label={t("btgs.maintenance.warrantyReference", "Card or contract no.")} placeholder={t("btgs.maintenance.warrantyReference", "Card or contract no.")} value={warranty.reference} onChange={(event) => setWarranty({ ...warranty, reference: event.target.value })} />
            <div className="flex gap-2">
              <Button
                disabled={!warranty.provider.trim() || !warranty.startsOn || !warranty.endsOn}
                onClick={() => void run(() => native(api.PUT("/api/asset-maintenance/assets/{assetId}/warranty", { params: { path: { assetId } }, body: { provider: warranty.provider, startsOn: warranty.startsOn, endsOn: warranty.endsOn, terms: warranty.terms.trim() || null, reference: warranty.reference.trim() || null } } as never)), () => setWarranty(null))}
              >
                {t("btgs.common.save", "Save")}
              </Button>
              {data.warranty ? <Button variant="ghost" onClick={() => void run(() => native(api.POST("/api/asset-maintenance/assets/{assetId}/warranty/void", { params: { path: { assetId } }, body: {} } as never)), () => setWarranty(null))}>{t("btgs.maintenance.warrantyVoid", "Remove")}</Button> : null}
              <Button variant="ghost" onClick={() => setWarranty(null)}>{t("btgs.common.cancel", "Cancel")}</Button>
            </div>
          </div>
        ) : null}
      </section>

      <section className="space-y-2" data-testid="asset-tickets">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">{t("btgs.maintenance.tabs.tickets", "Tickets")}</h2>
          {writable && !ticket ? <Button size="sm" onClick={() => setTicket({ title: "", problem: "", priority: "normal", technicianId: "", technicianName: "", takeDown: false })}>{t("btgs.maintenance.newTicket", "New ticket")}</Button> : null}
        </div>
        {ticket ? (
          <div className="grid gap-2 rounded-md border border-line p-3 sm:grid-cols-2" data-testid="ticket-form">
            <Input aria-label={t("btgs.maintenance.ticketTitle", "What is wrong")} placeholder={t("btgs.maintenance.ticketTitle", "What is wrong")} value={ticket.title} onChange={(event) => setTicket({ ...ticket, title: event.target.value })} />
            <NativeSelect aria-label={t("btgs.maintenance.priority", "Priority")} value={ticket.priority} onChange={(event) => setTicket({ ...ticket, priority: event.target.value as Priority })}>
              {PRIORITIES.map((value) => <option key={value} value={value}>{t(`btgs.maintenance.priorities.${value}`, value)}</option>)}
            </NativeSelect>
            <Input aria-label={t("btgs.maintenance.problem", "Details")} placeholder={t("btgs.maintenance.problem", "Details")} value={ticket.problem} onChange={(event) => setTicket({ ...ticket, problem: event.target.value })} />
            <NativeSelect aria-label={t("btgs.maintenance.technicianStaff", "Technician from the staff")} value={ticket.technicianId} onChange={(event) => setTicket({ ...ticket, technicianId: event.target.value })}>
              <option value="">{t("btgs.maintenance.technicianOutside", "Someone from outside")}</option>
              {technicians.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
            </NativeSelect>
            {ticket.technicianId ? null : <Input aria-label={t("btgs.maintenance.technician", "Technician")} placeholder={t("btgs.maintenance.technician", "Technician")} value={ticket.technicianName} onChange={(event) => setTicket({ ...ticket, technicianName: event.target.value })} />}
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={ticket.takeDown} onChange={(event) => setTicket({ ...ticket, takeDown: event.target.checked })} />
              {t("btgs.maintenance.takeDown", "Out of use until the ticket closes")}
            </label>
            <div className="flex gap-2">
              <Button disabled={!ticket.title.trim()} onClick={() => void run(() => native(api.POST("/api/asset-maintenance/tickets", { body: { assetId, title: ticket.title, problem: ticket.problem.trim() || null, priority: ticket.priority, technicianId: ticket.technicianId || null, technicianName: ticket.technicianId ? null : ticket.technicianName.trim() || null, takeDown: ticket.takeDown } as never })), () => setTicket(null))}>
                {t("btgs.maintenance.openTicket", "Open ticket")}
              </Button>
              <Button variant="ghost" onClick={() => setTicket(null)}>{t("btgs.common.cancel", "Cancel")}</Button>
            </div>
          </div>
        ) : null}
        {closing ? (
          <div className="grid gap-2 rounded-md border border-line p-3 sm:grid-cols-2" data-testid="ticket-close-form">
            <Input aria-label={t("btgs.maintenance.cost", "Cost")} inputMode="decimal" placeholder={t("btgs.maintenance.cost", "Cost")} value={closing.cost} onChange={(event) => setClosing({ ...closing, cost: event.target.value })} />
            <NativeSelect aria-label={t("btgs.maintenance.paidWith", "Paid")} value={closing.paidWith} onChange={(event) => setClosing({ ...closing, paidWith: event.target.value as PaidWith | "" })}>
              <option value="">{t("btgs.maintenance.paidWithChoose", "How was it paid?")}</option>
              {PAID_WITH.map((value) => <option key={value} value={value}>{t(`btgs.maintenance.paid.${value}`, value)}</option>)}
            </NativeSelect>
            <Input aria-label={t("btgs.maintenance.paidTo", "Paid to")} placeholder={t("btgs.maintenance.paidTo", "Paid to")} value={closing.vendorName} onChange={(event) => setClosing({ ...closing, vendorName: event.target.value })} />
            <Input aria-label={t("btgs.maintenance.closeNote", "What was done")} placeholder={t("btgs.maintenance.closeNote", "What was done")} value={closing.closeNote} onChange={(event) => setClosing({ ...closing, closeNote: event.target.value })} />
            <div className="flex gap-2">
              <Button onClick={closeTicket}>{t("btgs.maintenance.close", "Close")}</Button>
              <Button variant="ghost" onClick={() => setClosing(null)}>{t("btgs.common.cancel", "Cancel")}</Button>
            </div>
          </div>
        ) : null}
        {data.tickets.length === 0 ? (
          <p className="text-sm text-ink-3">{t("btgs.maintenance.noTickets", "No ticket.")}</p>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line">
            {data.tickets.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <span>
                  <b>{row.number}</b> · {row.title}
                  {row.technician ? ` · ${row.technician}` : ""}
                  {num(row.cost) > 0 ? ` · ${num(row.cost).toLocaleString()} (${t(`btgs.maintenance.paid.${row.paidWith ?? "cash"}`, row.paidWith ?? "")})` : ""}
                  {row.closeNote ? ` · ${row.closeNote}` : ""}{" "}
                  <Badge variant={toneOf(row.priority)}>{t(`btgs.maintenance.priorities.${row.priority}`, row.priority)}</Badge>{" "}
                  <Badge variant={toneOf(row.status)}>{t(`btgs.maintenance.ticketStatuses.${row.status}`, row.status)}</Badge>
                  {row.underWarranty ? <Badge variant="success">{t("btgs.maintenance.underWarranty", "Under warranty: {provider}", { provider: row.warrantyProvider ?? "" })}</Badge> : null}
                  {(row.downNotes ?? []).map((note) => <span key={note.text} className="block text-xs text-warning">{note.text}</span>)}
                </span>
                {ticketActions(row)}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2" data-testid="asset-plans">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">{t("btgs.maintenance.plans", "Planned service")}</h2>
          {writable && !plan ? <Button size="sm" variant="outline" onClick={() => setPlan({ title: "", everyDays: "30", startDay: "" })}>{t("btgs.maintenance.addPlan", "Plan a service")}</Button> : null}
        </div>
        {plan ? (
          <div className="flex flex-wrap gap-2 rounded-md border border-line p-3" data-testid="plan-form">
            <Input className="max-w-[260px]" aria-label={t("btgs.maintenance.planTitle", "Service")} placeholder={t("btgs.maintenance.planTitle", "Service")} value={plan.title} onChange={(event) => setPlan({ ...plan, title: event.target.value })} />
            <Input className="max-w-[120px]" aria-label={t("btgs.maintenance.everyDays", "Every (days)")} inputMode="numeric" placeholder={t("btgs.maintenance.everyDays", "Every (days)")} value={plan.everyDays} onChange={(event) => setPlan({ ...plan, everyDays: event.target.value })} />
            <Input className="max-w-[170px]" type="date" aria-label={t("btgs.maintenance.startDay", "First due")} value={plan.startDay} onChange={(event) => setPlan({ ...plan, startDay: event.target.value })} />
            <Button disabled={!plan.title.trim() || !(Number(plan.everyDays) >= 1)} onClick={() => void run(() => native(api.POST("/api/asset-maintenance/plans", { body: { assetId, title: plan.title, everyDays: Math.trunc(Number(plan.everyDays)), startDay: plan.startDay || null } as never })), () => setPlan(null))}>
              {t("btgs.common.save", "Save")}
            </Button>
            <Button variant="ghost" onClick={() => setPlan(null)}>{t("btgs.common.cancel", "Cancel")}</Button>
          </div>
        ) : null}
        {data.plans.length === 0 ? (
          <p className="text-sm text-ink-3">{t("btgs.maintenance.noPlans", "No planned service.")}</p>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line">
            {data.plans.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <span>
                  {row.title} · {t("btgs.maintenance.every", "every {days} days", { days: row.everyDays })} · {t("btgs.maintenance.nextDue", "service {day}", { day: row.nextDueDay })}
                  {row.lastDoneDay ? ` · ${t("btgs.maintenance.lastDone", "last {day}", { day: row.lastDoneDay })}` : ""}{" "}
                  {row.due ? <Badge variant={toneOf(row.due)}>{t(`btgs.maintenance.due.${row.due}`, row.due)}</Badge> : <Badge variant="neutral">{t(`btgs.maintenance.planStatuses.${row.status}`, row.status)}</Badge>}
                </span>
                {writable ? (
                  <span className="flex flex-wrap gap-1">
                    {row.status === "active" && !row.openTicketId ? <Button size="sm" variant="outline" onClick={() => void run(() => native(api.POST("/api/asset-maintenance/plans/{planId}/ticket", { params: { path: { planId: row.id } }, body: {} as never })))}>{t("btgs.maintenance.openTicket", "Open ticket")}</Button> : null}
                    {row.status !== "ended" ? (
                      <Button size="sm" variant="ghost" onClick={() => void run(() => native(api.PATCH("/api/asset-maintenance/plans/{planId}", { params: { path: { planId: row.id } }, body: { status: row.status === "active" ? "paused" : "active" } as never })))}>
                        {row.status === "active" ? t("btgs.maintenance.pause", "Pause") : t("btgs.maintenance.resume", "Resume")}
                      </Button>
                    ) : null}
                    {row.status !== "ended" ? <Button size="sm" variant="ghost" onClick={() => void run(() => native(api.PATCH("/api/asset-maintenance/plans/{planId}", { params: { path: { planId: row.id } }, body: { status: "ended" } as never })))}>{t("btgs.maintenance.end", "End")}</Button> : null}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2" data-testid="asset-downtimes">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">{t("btgs.maintenance.downtime", "Downtime")}</h2>
          {writable && !downtime ? <Button size="sm" variant="outline" onClick={() => setDowntime({ reason: "", from: "", until: "" })}>{t("btgs.maintenance.takeOut", "Take out of use")}</Button> : null}
        </div>
        {downtime ? (
          <div className="flex flex-wrap gap-2 rounded-md border border-line p-3" data-testid="downtime-form">
            <Input className="max-w-[260px]" aria-label={t("btgs.maintenance.reason", "Why")} placeholder={t("btgs.maintenance.reason", "Why")} value={downtime.reason} onChange={(event) => setDowntime({ ...downtime, reason: event.target.value })} />
            <Input className="max-w-[210px]" type="datetime-local" aria-label={t("btgs.maintenance.from", "From (empty: now)")} value={downtime.from} onChange={(event) => setDowntime({ ...downtime, from: event.target.value })} />
            <Input className="max-w-[210px]" type="datetime-local" aria-label={t("btgs.maintenance.until", "Until (empty: until ended)")} value={downtime.until} onChange={(event) => setDowntime({ ...downtime, until: event.target.value })} />
            <Button disabled={!downtime.reason.trim()} onClick={() => void run(() => native(api.POST("/api/asset-maintenance/downtimes", { body: { assetId, reason: downtime.reason, startsAt: isoOrNull(downtime.from), endsAt: isoOrNull(downtime.until) } as never })), () => setDowntime(null))}>
              {t("btgs.common.save", "Save")}
            </Button>
            <Button variant="ghost" onClick={() => setDowntime(null)}>{t("btgs.common.cancel", "Cancel")}</Button>
          </div>
        ) : null}
        {data.downtimes.length === 0 ? (
          <p className="text-sm text-ink-3">{t("btgs.maintenance.noDowntime", "Never out of use.")}</p>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line">
            {data.downtimes.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <span>
                  {windowText(row.startsAt, row.endsAt, t("btgs.maintenance.untilEnded", "until ended"))} · {row.reason}
                  {row.ticketNumber ? ` · ${row.ticketNumber}` : ""}
                  {row.resourceName ? ` · ${t("btgs.maintenance.blocks", "blocks {name}", { name: row.resourceName })}` : ""}{" "}
                  <Badge variant={row.status === "open" ? "danger" : "neutral"}>{t(`btgs.maintenance.downtimeStatuses.${row.status}`, row.status)}</Badge>
                  {(row.notes ?? []).map((note) => <span key={note.text} className="block text-xs text-warning">{note.text}</span>)}
                </span>
                {writable && row.status === "open" ? (
                  <span className="flex gap-1">
                    <Button size="sm" variant="outline" onClick={() => void run(() => native(api.POST("/api/asset-maintenance/downtimes/{downtimeId}/end", { params: { path: { downtimeId: row.id } } })))}>{t("btgs.maintenance.endNow", "Back in use")}</Button>
                    <Button size="sm" variant="ghost" onClick={() => void run(() => native(api.POST("/api/asset-maintenance/downtimes/{downtimeId}/cancel", { params: { path: { downtimeId: row.id } } })))}>{t("btgs.common.cancel", "Cancel")}</Button>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

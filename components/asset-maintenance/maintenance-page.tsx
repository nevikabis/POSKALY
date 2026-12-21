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
import { num, toneOf, windowText, type Downtime, type MaintainedAsset, type ServicePlan, type Ticket, type TicketStatus } from "@/lib/asset-maintenance/maintenance-view";

type Tab = "assets" | "tickets" | "due" | "down";

/**
 * BT Wave 1 Lane S (D-778): Inventory → Maintenance, at `/inventory/maintenance` (Settings → Inventory "Asset maintenance"; gym,
 * laundry and hotel start with it on). Four tabs: the assets (open tickets, down now, next service, linked resource; each opens
 * its own page), the tickets, the planned service due, and the equipment down now with what is planned. A ticket from a due
 * plan opens here; the rest of the work is on the asset's page. `inventory.maintenance` writes.
 */
export function MaintenancePage({ canEdit }: { canEdit: boolean }) {
  const t = useFallbackTranslator(useTranslations());
  const [tab, setTab] = useState<Tab>("assets");
  const [enabled, setEnabled] = useState(true);
  const [search, setSearch] = useState("");
  const [assets, setAssets] = useState<MaintainedAsset[] | null>(null);
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [ticketStatus, setTicketStatus] = useState<TicketStatus | "any">("open");
  const [plans, setPlans] = useState<ServicePlan[] | null>(null);
  const [down, setDown] = useState<{ down: Downtime[]; upcoming: Downtime[] } | null>(null);

  const load = useCallback(async () => {
    try {
      if (tab === "assets") {
        const answer = (await native(api.GET("/api/asset-maintenance/assets", { params: { query: search.trim() ? { search: search.trim() } : {} } }))) as { assets: MaintainedAsset[]; enabled: boolean };
        setAssets(answer.assets);
        setEnabled(answer.enabled);
      } else if (tab === "tickets") {
        setTickets(((await native(api.GET("/api/asset-maintenance/tickets", { params: { query: { status: ticketStatus, ...(search.trim() ? { search: search.trim() } : {}) } } }))) as { tickets: Ticket[] }).tickets);
      } else if (tab === "due") {
        setPlans(((await native(api.GET("/api/asset-maintenance/plans/due", { params: { query: { soonDays: 14 } } }))) as { plans: ServicePlan[] }).plans);
      } else {
        setDown((await native(api.GET("/api/asset-maintenance/down", {}))) as { down: Downtime[]; upcoming: Downtime[] });
      }
    } catch (error) {
      toast.error(describeApiError(error, t("btgs.maintenance.loadFailed", "Maintenance could not be loaded")));
    }
  }, [tab, search, ticketStatus, t]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 200);
    return () => clearTimeout(timer);
  }, [load]);

  const ticketFromPlan = async (plan: ServicePlan) => {
    try {
      await native(api.POST("/api/asset-maintenance/plans/{planId}/ticket", { params: { path: { planId: plan.id } }, body: {} as never }));
      toast.success(t("btgs.maintenance.ticketOpened", "Ticket opened"));
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("btgs.maintenance.saveFailed", "It could not be saved")));
    }
  };

  const tabs: Array<{ key: Tab; label: string }> = [
    { key: "assets", label: t("btgs.maintenance.tabs.assets", "Equipment") },
    { key: "tickets", label: t("btgs.maintenance.tabs.tickets", "Tickets") },
    { key: "due", label: t("btgs.maintenance.tabs.due", "Service due") },
    { key: "down", label: t("btgs.maintenance.tabs.down", "Equipment down") },
  ];

  return (
    <div className="mx-auto w-full max-w-[1100px] space-y-6 px-4 py-6 sm:px-6" data-testid="maintenance-page">
      <PageHeader title={t("btgs.maintenance.title", "Maintenance")} description={t("btgs.maintenance.description", "Your equipment's tickets, planned service and downtime, on the fixed assets in Accounting.")} />
      {!enabled ? <p className="rounded-md border border-line p-3 text-sm text-ink-3">{t("btgs.maintenance.off", "Asset maintenance is switched off in Settings → Inventory. You can still read what was recorded.")}</p> : null}
      <div className="flex flex-wrap items-center gap-2" role="tablist">
        {tabs.map((entry) => (
          <Button key={entry.key} size="sm" role="tab" aria-selected={tab === entry.key} variant={tab === entry.key ? "default" : "ghost"} onClick={() => setTab(entry.key)}>
            {entry.label}
          </Button>
        ))}
        {tab === "assets" || tab === "tickets" ? <Input className="ms-auto max-w-[240px]" aria-label={t("btgs.maintenance.search", "Search")} placeholder={t("btgs.maintenance.search", "Search")} value={search} onChange={(event) => setSearch(event.target.value)} /> : null}
        {tab === "tickets" ? (
          <NativeSelect aria-label={t("btgs.common.status", "Status")} value={ticketStatus} onChange={(event) => setTicketStatus(event.target.value as TicketStatus | "any")}>
            {(["open", "closed", "cancelled", "any"] as const).map((value) => <option key={value} value={value}>{t(`btgs.maintenance.ticketStatuses.${value}`, value)}</option>)}
          </NativeSelect>
        ) : null}
      </div>

      {tab === "assets" ? (
        assets === null ? <Skeleton className="h-40 w-full" /> : assets.length === 0 ? (
          <p className="text-sm text-ink-3">{t("btgs.maintenance.noAssets", "No fixed asset yet: add your equipment in Accounting → Fixed assets.")}</p>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line" data-testid="maintenance-assets">
            {assets.map((asset) => (
              <li key={asset.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <Link className="font-medium hover:underline" href={`/inventory/maintenance/${asset.id}`}>
                  {asset.name} <span className="text-ink-3">{asset.number}</span>
                </Link>
                <span className="flex flex-wrap items-center gap-2 text-ink-3">
                  {asset.locationName ?? t("btgs.maintenance.wholeBusiness", "Whole business")}
                  {asset.resourceName ? ` · ${asset.resourceName}` : ""}
                  {asset.nextDueDay ? ` · ${t("btgs.maintenance.nextDue", "service {day}", { day: asset.nextDueDay })}` : ""}
                  {asset.openTickets > 0 ? <Badge variant="info">{t("btgs.maintenance.openTickets", "{count} open", { count: asset.openTickets })}</Badge> : null}
                  {asset.downNow ? <Badge variant="danger">{t("btgs.maintenance.down", "Down")}</Badge> : null}
                </span>
              </li>
            ))}
          </ul>
        )
      ) : null}

      {tab === "tickets" ? (
        tickets === null ? <Skeleton className="h-40 w-full" /> : tickets.length === 0 ? (
          <p className="text-sm text-ink-3">{t("btgs.maintenance.noTickets", "No ticket.")}</p>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line" data-testid="maintenance-tickets">
            {tickets.map((ticket) => (
              <li key={ticket.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <Link className="hover:underline" href={`/inventory/maintenance/${ticket.assetId}`}>
                  <b>{ticket.number}</b> · {ticket.title} · {ticket.assetName}
                </Link>
                <span className="flex items-center gap-2 text-ink-3">
                  {ticket.technician ? ticket.technician : ""}
                  {num(ticket.cost) > 0 ? ` · ${num(ticket.cost).toLocaleString()}` : ""}
                  <Badge variant={toneOf(ticket.priority)}>{t(`btgs.maintenance.priorities.${ticket.priority}`, ticket.priority)}</Badge>
                  <Badge variant={toneOf(ticket.status)}>{t(`btgs.maintenance.ticketStatuses.${ticket.status}`, ticket.status)}</Badge>
                </span>
              </li>
            ))}
          </ul>
        )
      ) : null}

      {tab === "due" ? (
        plans === null ? <Skeleton className="h-40 w-full" /> : plans.length === 0 ? (
          <p className="text-sm text-ink-3">{t("btgs.maintenance.nothingDue", "No service due in the next two weeks.")}</p>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line" data-testid="maintenance-due">
            {plans.map((plan) => (
              <li key={plan.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <Link className="hover:underline" href={`/inventory/maintenance/${plan.assetId}`}>
                  {plan.title} · {plan.assetName}
                </Link>
                <span className="flex items-center gap-2">
                  <span className="text-ink-3">{plan.nextDueDay}</span>
                  {plan.due ? <Badge variant={toneOf(plan.due)}>{t(`btgs.maintenance.due.${plan.due}`, plan.due)}</Badge> : null}
                  {plan.openTicketId ? (
                    <Badge variant="info">{t("btgs.maintenance.ticketOpen", "Ticket open")}</Badge>
                  ) : canEdit && enabled ? (
                    <Button size="sm" variant="outline" onClick={() => void ticketFromPlan(plan)}>{t("btgs.maintenance.openTicket", "Open ticket")}</Button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )
      ) : null}

      {tab === "down" ? (
        down === null ? <Skeleton className="h-40 w-full" /> : (
          <div className="space-y-4" data-testid="maintenance-down">
            <section className="space-y-2">
              <h2 className="text-sm font-semibold">{t("btgs.maintenance.downNow", "Down now")}</h2>
              {down.down.length === 0 ? <p className="text-sm text-ink-3">{t("btgs.maintenance.allUp", "Everything is in use.")}</p> : <DowntimeList rows={down.down} />}
            </section>
            <section className="space-y-2">
              <h2 className="text-sm font-semibold">{t("btgs.maintenance.upcoming", "Planned")}</h2>
              {down.upcoming.length === 0 ? <p className="text-sm text-ink-3">{t("btgs.maintenance.noneUpcoming", "No downtime planned.")}</p> : <DowntimeList rows={down.upcoming} />}
            </section>
          </div>
        )
      ) : null}
    </div>
  );
}

function DowntimeList({ rows }: { rows: Downtime[] }) {
  const t = useFallbackTranslator(useTranslations());
  return (
    <ul className="divide-y divide-line rounded-md border border-line">
      {rows.map((row) => (
        <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
          <Link className="hover:underline" href={`/inventory/maintenance/${row.assetId}`}>
            <b>{row.assetName}</b> · {row.reason}
            {row.ticketNumber ? ` · ${row.ticketNumber}` : ""}
          </Link>
          <span className="text-ink-3">
            {windowText(row.startsAt, row.endsAt, t("btgs.maintenance.untilEnded", "until ended"))}
            {row.resourceName ? ` · ${t("btgs.maintenance.blocks", "blocks {name}", { name: row.resourceName })}` : ""}
            {row.locationName ? ` · ${row.locationName}` : ""}
          </span>
        </li>
      ))}
    </ul>
  );
}

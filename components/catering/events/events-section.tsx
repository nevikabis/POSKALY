"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FilterField, FiltersBar, SearchField } from "@/components/common/filters-bar";
import { PagePrimary } from "@/components/common/section-page";
import { CalendarDays } from "@/components/icons/i/calendar-days";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { cGet, EVENT_STATUSES, money, statusVariant, type CateringCan, type EventSummary } from "@/lib/catering/catering-api";
import { useDayLabel } from "@/components/common/use-day-label";
import { EventCreateDialog } from "./event-create-dialog";

/**
 * BT C1 Catering (D-805): the events: the open ones first by default, filtered by status, words (number, title, customer,
 * phone) and days (an event with a session in them); a new event (catering.manage) opens on its own page once made.
 */
export function EventsSection({ branchId, branches, can, eventsHref }: { branchId: string; branches: Array<{ id: string; name: string }>; can: CateringCan; eventsHref: string }) {
  const t = useTranslations("catering.c1.events");
  const tStatus = useTranslations("catering.c1.statuses");
  const tType = useTranslations("catering.c1.types");
  const router = useRouter();
  const [status, setStatus] = useState<string>("open");
  const [q, setQ] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [rows, setRows] = useState<EventSummary[] | null>(null);
  const [creating, setCreating] = useState(false);
  const dayLabel = useDayLabel();

  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      cGet<{ events: EventSummary[] }>("/events", { status, q: q.trim() || undefined, from: from || undefined, to: to || undefined, locationId: branchId || undefined, limit: 200 })
        .then((value) => live && setRows(value.events))
        .catch((error) => toast.error(describeApiError(error, t("loadFailed"))));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [status, q, from, to, branchId, t]);

  return (
    <section className="space-y-4 text-small" data-testid="catering-events">
      <PagePrimary>{can.manage ? <Button onClick={() => setCreating(true)}>{t("new")}</Button> : null}</PagePrimary>
      <FiltersBar>
        <SearchField label={t("search")} value={q} onChange={setQ} />
        <NativeSelect className="w-44" value={status} onChange={(event) => setStatus(event.target.value)} aria-label={t("status")}>
          <option value="open">{t("open")}</option>
          <option value="any">{t("any")}</option>
          {EVENT_STATUSES.map((value) => <option key={value} value={value}>{tStatus(value)}</option>)}
        </NativeSelect>
        <FilterField id="catering-events-from" label={t("from")}>
          <DateField id="catering-events-from" clearable placeholder={t("from")} value={from} onChange={setFrom} />
        </FilterField>
        <FilterField id="catering-events-to" label={t("to")}>
          <DateField id="catering-events-to" clearable placeholder={t("to")} value={to} onChange={setTo} />
        </FilterField>
      </FiltersBar>
      {rows && rows.length === 0 ? <EmptyState kind="empty" icon={<CalendarDays />} title={t("none")} /> : null}
      {rows && rows.length > 0 ? (
        <div className="overflow-x-auto rounded-control border border-border">
          <table className="w-full text-start">
            <thead className="bg-muted text-ink-3">
              <tr>
                <th className="px-3 py-2 text-start">{t("number")}</th>
                <th className="px-3 py-2 text-start">{t("customer")}</th>
                <th className="px-3 py-2 text-start">{t("kind")}</th>
                <th className="px-3 py-2 text-start">{t("days")}</th>
                <th className="px-3 py-2 text-end">{t("sessions")}</th>
                <th className="px-3 py-2 text-end">{t("guests")}</th>
                <th className="px-3 py-2 text-end">{t("contract")}</th>
                <th className="px-3 py-2 text-start">{t("status")}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="px-3 py-2">
                    <Link href={`${eventsHref}/${row.id}`} className="font-medium text-action hover:underline">{row.number}</Link>
                    {row.title ? <span className="block text-caption text-ink-3">{row.title}</span> : null}
                  </td>
                  <td className="px-3 py-2">
                    {row.customerName}
                    {row.customerPhone ? <span className="block text-caption text-ink-3">{row.customerPhone}</span> : null}
                  </td>
                  <td className="px-3 py-2">{tType(row.eventType)}</td>
                  <td className="px-3 py-2 tabular-nums">{row.firstDay ? (row.lastDay && row.lastDay !== row.firstDay ? `${dayLabel(row.firstDay)} → ${dayLabel(row.lastDay)}` : dayLabel(row.firstDay)) : "—"}</td>
                  <td className="px-3 py-2 text-end tabular-nums">{row.sessions}</td>
                  <td className="px-3 py-2 text-end tabular-nums">{row.guests}</td>
                  <td className="px-3 py-2 text-end tabular-nums">{money(row.contractTotal)}</td>
                  <td className="px-3 py-2"><Badge variant={statusVariant(row.status)}>{tStatus(row.status)}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {creating ? (
        <EventCreateDialog
          branches={branches}
          branchId={branchId}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            router.push(`${eventsHref}/${id}`);
          }}
        />
      ) : null}
    </section>
  );
}

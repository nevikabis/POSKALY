"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { usePathname } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { cGet, statusVariant, type CateringCan, type CateringEvent } from "@/lib/catering/catering-api";
import EventLogisticsTab from "@/components/catering/logistics/event-logistics-tab";
import EventPaymentsTab from "@/components/catering/payments/event-payments-tab";
import EventProductionTab from "@/components/catering/production/event-production-tab";
import { EventOverview } from "./event-overview";

/**
 * BT C1 Catering (D-805; §9.5 Web): an event's page (`/catering/events/<id>`): its number, customer and status, and four
 * tabs: the overview (C1: the booking, its sessions with their menus, the quotation and terms, confirm, cancel, the history),
 * the money (C2: instalments, receipts, pay links, the cancel and close dialogs), the cooking (C3) and the logistics (C4).
 * Each lane's tab is its own default export taking the event's id.
 */

const TABS = ["overview", "payments", "production", "logistics"] as const;
type Tab = (typeof TABS)[number];

export function CateringEventPage({ eventId, can }: { eventId: string; can: CateringCan }) {
  const t = useTranslations("catering.c1.event");
  const tStatus = useTranslations("catering.c1.statuses");
  const tType = useTranslations("catering.c1.types");
  const pathname = usePathname() ?? "";
  const eventsHref = pathname.replace(/\/[^/]+\/?$/, "");
  const [tab, setTab] = useState<Tab>("overview");
  const [event, setEvent] = useState<CateringEvent | null>(null);
  const [missing, setMissing] = useState(false);

  const reload = useCallback(async () => {
    try {
      setEvent(await cGet<CateringEvent>(`/events/${eventId}`));
    } catch (error) {
      setMissing(true);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [eventId, t]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const shown = TABS.filter((key) => key === "overview" || key === "payments" || (key === "production" ? can.production || can.manage : can.logistics || can.manage));

  return (
    <PageShell width="record" data-testid="catering-event-page">
      <Link href={eventsHref} className="text-small text-action hover:underline">{t("back")}</Link>
      {missing && !event ? <p className="text-ink-3">{t("notFound")}</p> : null}
      {event ? (
        <>
          <PageHeader
            title={`${event.number}${event.title ? ` · ${event.title}` : ""}`}
            description={`${event.customerName}${event.customerPhone ? ` · ${event.customerPhone}` : ""} · ${tType(event.eventType)} · ${event.locationName}`}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={statusVariant(event.status)}>{tStatus(event.status)}</Badge>
            {event.firstDay ? <span className="text-small text-ink-3">{event.lastDay && event.lastDay !== event.firstDay ? `${event.firstDay} → ${event.lastDay}` : event.firstDay}</span> : null}
          </div>
          <nav className="flex flex-wrap gap-1 border-b" aria-label={t("tabsLabel")}>
            {shown.map((key) => (
              <Button
                key={key}
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setTab(key)}
                aria-current={key === tab ? "page" : undefined}
                className={`rounded-b-none ${key === tab ? "border-b-2 border-action font-semibold text-ink" : "text-ink-3 hover:text-ink"}`}
              >
                {t(`tabs.${key}`)}
              </Button>
            ))}
          </nav>
          {tab === "overview" ? <EventOverview event={event} can={can} onChanged={setEvent} onReload={reload} /> : null}
          {tab === "payments" ? <EventPaymentsTab eventId={event.id} onChanged={() => void reload()} /> : null}
          {tab === "production" ? <EventProductionTab eventId={event.id} /> : null}
          {tab === "logistics" ? <EventLogisticsTab eventId={event.id} /> : null}
        </>
      ) : null}
    </PageShell>
  );
}

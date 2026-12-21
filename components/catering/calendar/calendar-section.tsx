"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { CalendarDays } from "@/components/icons/i/calendar-days";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { addDays, cGet, hhmm, statusVariant, todayDay, type CateringCalendar } from "@/lib/catering/catering-api";
import { useDayLabel } from "@/components/common/use-day-label";

/**
 * BT C1 Catering (D-805; §২ row 2): the calendar: a month of sessions by day, each day's guests against the kitchen's
 * daily capacity (Settings → Catering): a day over it is marked, never refused. A session opens its event.
 */

function monthOf(day: string): { from: string; to: string } {
  const from = `${day.slice(0, 7)}-01`;
  const next = new Date(`${from}T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  return { from, to: addDays(next.toISOString().slice(0, 10), -1) };
}

export function CalendarSection({ branchId, eventsHref }: { branchId: string; eventsHref: string }) {
  const t = useTranslations("catering.c1.calendar");
  const tStatus = useTranslations("catering.c1.statuses");
  const [anchor, setAnchor] = useState(todayDay());
  const [data, setData] = useState<CateringCalendar | null>(null);
  const range = useMemo(() => monthOf(anchor), [anchor]);
  const dayLabel = useDayLabel();

  useEffect(() => {
    let live = true;
    cGet<CateringCalendar>("/calendar", { from: range.from, to: range.to, locationId: branchId || undefined })
      .then((value) => live && setData(value))
      .catch((error) => toast.error(describeApiError(error, t("loadFailed"))));
    return () => {
      live = false;
    };
  }, [range, branchId, t]);

  const move = (months: number) => {
    const date = new Date(`${range.from}T00:00:00Z`);
    date.setUTCMonth(date.getUTCMonth() + months);
    setAnchor(date.toISOString().slice(0, 10));
  };

  const days = useMemo(() => {
    if (!data) return [];
    const byDay = new Map<string, CateringCalendar["sessions"]>();
    for (const session of data.sessions) byDay.set(session.serveDate, [...(byDay.get(session.serveDate) ?? []), session]);
    return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [data]);
  const load = new Map((data?.days ?? []).map((day) => [day.day, day]));

  return (
    <section className="space-y-4 text-small" data-testid="catering-calendar">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => move(-1)}>{t("previous")}</Button>
        <span className="min-w-40 text-center font-semibold">{t("month", { from: dayLabel(range.from), to: dayLabel(range.to) })}</span>
        <Button size="sm" variant="outline" onClick={() => move(1)}>{t("next")}</Button>
        <Button size="sm" variant="ghost" onClick={() => setAnchor(todayDay())}>{t("today")}</Button>
        <span className="ms-auto text-ink-3">{data?.capacity ? t("capacity", { capacity: data.capacity }) : t("noCapacity")}</span>
      </div>
      {data && data.warnings.length > 0 ? (
        <p className="rounded-control border border-status-warning-line bg-status-warning-soft px-3 py-2" role="status">
          {t("overWarning", { days: data.warnings.map((warning) => `${dayLabel(warning.day)} (${warning.guests}/${warning.capacity})`).join(", ") })}
        </p>
      ) : null}
      {data && days.length === 0 ? <EmptyState kind="empty" icon={<CalendarDays />} title={t("none")} /> : null}
      <ul className="space-y-3">
        {days.map(([day, sessions]) => {
          const facts = load.get(day);
          return (
            <li key={day} className={`rounded-control border p-3 ${facts?.over ? "border-status-warning-line" : "border-border"}`}>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">{dayLabel(day)}</span>
                <span className={facts?.over ? "font-semibold text-warning" : "text-ink-3"}>
                  {facts ? (data?.capacity ? t("dayGuestsOf", { guests: facts.guests, capacity: data.capacity }) : t("dayGuests", { guests: facts.guests })) : null}
                </span>
              </div>
              <ul className="divide-y">
                {sessions.map((session) => (
                  <li key={session.sessionId} className="flex flex-wrap items-center gap-3 py-2">
                    <span className="w-24 tabular-nums">{hhmm(session.serveAt)}{session.endsAt ? `–${hhmm(session.endsAt)}` : ""}</span>
                    <Link href={`${eventsHref}/${session.eventId}`} className="font-medium text-action hover:underline">
                      {session.number} · {session.name}
                    </Link>
                    <span className="text-ink-3">{session.title ?? session.customerName}</span>
                    {session.venue ? <span className="text-ink-3">{session.venue}</span> : null}
                    <span className="ms-auto tabular-nums">{t("guests", { guests: session.guests })}</span>
                    <Badge variant={statusVariant(session.eventStatus)}>{tStatus(session.eventStatus)}</Badge>
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { Clock } from "@/components/icons/i/clock";
import { Loader2 } from "@/components/icons/i/loader-2";
import { ShieldAlert } from "@/components/icons/i/shield-alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { addDays } from "@/lib/dates/business-time";
import { ACCESS_END_WARNING_DAYS } from "@/lib/auth/access-gates";
import type { StaffAccess } from "@/lib/access/staff-access";

const EXTENSION_CHOICES = [30, 60, 120, 240, 480, 720] as const;

/** "Oct 19, 2026, 6:00 PM" on the business's clock, in the reader's language. */
export function formatAccessInstant(iso: string, locale: string, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(iso));
}

/**
 * Roles review 14 (and the optional half of 12), on a staff member's page:
 * the date and time their access ends — an outside auditor for 30 days — and,
 * when their role has sign-in hours, a one-time extension of those hours.
 * Saves on its own (lib/access/staff-access.ts). Not shown for the Owner,
 * whose access is never limited.
 */
export function StaffAccessCard({ memberId }: { memberId: string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [access, setAccess] = useState<StaffAccess | null>(null);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("18:00");
  const [minutes, setMinutes] = useState<string>("60");
  const [busy, setBusy] = useState<string | null>(null);

  const adopt = (next: StaffAccess) => {
    setAccess(next);
    setDate(next.accessEnds?.date ?? "");
    setTime(next.accessEnds?.time ?? "18:00");
  };

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ access: StaffAccess }>(`/api/staff/${memberId}/access`)
      .then(({ access: loaded }) => {
        if (live) adopt(loaded);
      })
      .catch((error) => toast.error(describeApiError(error, tSafe("team.accessEnd.loadFailed", "The access settings could not be loaded"))));
    return () => {
      live = false;
    };
  }, [memberId, tSafe]);

  if (!access) {
    return (
      <Card>
        <CardContent className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
          <Loader2 className="h-4 w-4 animate-spin" />
          {tSafe("common.loading", "Loading…")}
        </CardContent>
      </Card>
    );
  }

  const run = async (key: string, call: () => Promise<{ access: StaffAccess }>, done: string) => {
    setBusy(key);
    try {
      adopt((await call()).access);
      toast.success(done);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("team.accessEnd.saveFailed", "The change was not saved")));
    } finally {
      setBusy(null);
    }
  };

  const saveEnd = (end: { date: string; time: string } | null) =>
    run(
      end ? "end" : "remove",
      () => apiClient.put<{ access: StaffAccess }>(`/api/staff/${memberId}/access`, { accessEnds: end }),
      end ? tSafe("team.accessEnd.saved", "Access end date saved") : tSafe("team.accessEnd.removed", "Access end date removed"),
    );

  // "In 7 / 30 days" from today on the business's clock (or from the current end, to extend it).
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: access.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const from = access.accessEnds && access.accessEnds.date > today ? access.accessEnds.date : today;
  const dirty = date !== (access.accessEnds?.date ?? "") || (Boolean(date) && time !== (access.accessEnds?.time ?? "18:00"));
  const spinner = (key: string) => (busy === key ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CalendarClock className="h-4 w-4" />
          {tSafe("team.accessEnd.title", "Access end date")}
        </CardTitle>
        <CardDescription>
          {access.accessEndsAt
            ? tSafe("team.accessEnd.endsOn", "Their access ends on {when}. After that they cannot sign in and their sessions end.", {
                when: formatAccessInstant(access.accessEndsAt, locale, access.timeZone),
              })
            : tSafe("team.accessEnd.none", "No end date: their access lasts until it is changed. Give one for temporary access, such as an outside auditor.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {access.canChange ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-end gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor={`access-end-date-${memberId}`}>{tSafe("team.accessEnd.date", "Ends on")}</Label>
                <DateField
                  id={`access-end-date-${memberId}`}
                  value={date}
                  onChange={setDate}
                  disableBefore={new Date()}
                  placeholder={tSafe("team.accessEnd.pickDate", "Pick a date")}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`access-end-time-${memberId}`}>{tSafe("team.accessEnd.time", "At")}</Label>
                <Input id={`access-end-time-${memberId}`} type="time" className="w-32" value={time} onChange={(event) => setTime(event.target.value || "00:00")} />
              </div>
              <div className="flex gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setDate(addDays(from, 7))}>
                  {tSafe("team.accessEnd.plusDays", "+{count} days", { count: 7 })}
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={() => setDate(addDays(from, 30))}>
                  {tSafe("team.accessEnd.plusDays", "+{count} days", { count: 30 })}
                </Button>
              </div>
            </div>
            <p className="text-muted-foreground text-xs">
              {tSafe("team.accessEnd.clock", "On their clock ({timeZone}): their branch's time zone, or the business's. The people who manage them are told {days} days before.", {
                timeZone: access.timeZone,
                days: ACCESS_END_WARNING_DAYS,
              })}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              {access.accessEndsAt ? (
                <Button type="button" variant="ghost" disabled={busy !== null} onClick={() => void saveEnd(null)}>
                  {spinner("remove")}
                  {tSafe("team.accessEnd.remove", "Remove end date")}
                </Button>
              ) : null}
              <Button type="button" disabled={busy !== null || !date || !dirty} onClick={() => void saveEnd({ date, time })}>
                {spinner("end")}
                {tSafe("common.save", "Save")}
              </Button>
            </div>
          </div>
        ) : null}

        {access.roleSignInHours.enabled ? (
          <div className="space-y-2 border-t pt-4">
            <p className="flex items-center gap-1.5 text-sm font-medium">
              <Clock className="h-4 w-4" />
              {tSafe("team.extension.title", "Sign-in hours")}
            </p>
            {access.extension ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm">
                  {tSafe("team.extension.active", "May sign in outside their role's hours until {when} (allowed by {name}).", {
                    when: formatAccessInstant(access.extension.until, locale, access.timeZone),
                    name: access.extension.grantedByName || "—",
                  })}
                </p>
                {access.canChange ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() =>
                      void run(
                        "clear",
                        () => apiClient.delete<{ access: StaffAccess }>(`/api/staff/${memberId}/sign-in-extension`),
                        tSafe("team.extension.ended", "Extension ended"),
                      )
                    }
                  >
                    {spinner("clear")}
                    {tSafe("team.extension.end", "End now")}
                  </Button>
                ) : null}
              </div>
            ) : (
              <>
                <p className="text-muted-foreground text-sm">
                  {tSafe("team.extension.hint", "Their role lets them sign in only at set hours. For a one-off late shift, let them in for a while.")}
                </p>
                {access.canChange ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <NativeSelect value={minutes} onChange={(event) => setMinutes(event.target.value)} className="w-40" aria-label={tSafe("team.extension.for", "For")}>
                      {EXTENSION_CHOICES.map((choice) => (
                        <option key={choice} value={String(choice)}>
                          {choice < 60
                            ? tSafe("team.extension.minutes", "{count} minutes", { count: choice })
                            : tSafe("team.extension.hours", "{count} hours", { count: choice / 60 })}
                        </option>
                      ))}
                    </NativeSelect>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy !== null}
                      onClick={() =>
                        void run(
                          "extend",
                          () => apiClient.post<{ access: StaffAccess }>(`/api/staff/${memberId}/sign-in-extension`, { minutes: Number(minutes) }),
                          tSafe("team.extension.granted", "They can sign in outside their hours for now"),
                        )
                      }
                    >
                      {spinner("extend")}
                      {tSafe("team.extension.allow", "Allow sign-in now")}
                    </Button>
                  </div>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

/**
 * The staff list's and staff page's flags: two-step verification their role
 * requires and they have not set up (roles review 13), and when their access
 * ends — amber in the last days, red once it has (roles review 14).
 */
export function StaffAccessBadges({
  accessEndsAt,
  needsTwoFactor,
  className = "",
}: {
  accessEndsAt: string | null | undefined;
  needsTwoFactor: boolean | undefined;
  className?: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  // The time the row was drawn: a badge does not tick.
  const [now] = useState(() => Date.now());
  const ends = accessEndsAt ? new Date(accessEndsAt) : null;
  const left = ends ? ends.getTime() - now : null;
  const ended = left !== null && left <= 0;
  const soon = left !== null && left > 0 && left <= ACCESS_END_WARNING_DAYS * 24 * 60 * 60 * 1000;
  return (
    <>
      {needsTwoFactor ? (
        <Badge variant="outline" className={`${className} gap-1 border-amber-500/60 text-amber-700 dark:text-amber-400`}>
          <ShieldAlert className="h-3 w-3" />
          {tSafe("team.needsTwoFactor", "2-step needed")}
        </Badge>
      ) : null}
      {ends ? (
        <Badge
          variant={ended ? "destructive" : "outline"}
          className={`${className} gap-1 ${soon ? "border-amber-500/60 text-amber-700 dark:text-amber-400" : ""}`}
          title={new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(ends)}
        >
          <CalendarClock className="h-3 w-3" />
          {ended
            ? tSafe("team.accessEnd.ended", "Access ended")
            : tSafe("team.accessEnd.badge", "Ends {date}", {
                date: new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(ends),
              })}
        </Badge>
      ) : null}
    </>
  );
}

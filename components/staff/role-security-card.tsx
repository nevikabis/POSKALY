"use client";

import { useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { Clock } from "@/components/icons/i/clock";
import { Loader2 } from "@/components/icons/i/loader-2";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { isOvernight, type SignInHours, type SignInWindow, type Weekday } from "@/lib/auth/sign-in-hours";
import type { RoleSecurity } from "@/lib/access/role-security";
import { MAX_ROSTER_MARGIN_MINUTES } from "@/lib/auth/access-gates";

/** Monday first: the working week most businesses plan by. */
const WEEK: readonly Weekday[] = [1, 2, 3, 4, 5, 6, 0];

type DayDraft = { on: boolean; from: string; to: string };
type Draft = { hoursOn: boolean; days: Record<Weekday, DayDraft>; requireTwoFactor: boolean; byRoster: boolean; rosterMargin: string };

const DEFAULT_DAY: DayDraft = { on: false, from: "09:00", to: "18:00" };

function toDraft(security: RoleSecurity): Draft {
  const days = Object.fromEntries(WEEK.map((day) => [day, { ...DEFAULT_DAY }])) as Record<Weekday, DayDraft>;
  // One window per day on this card; the first is kept when a day has more.
  for (const window of [...security.signInHours.windows].reverse()) {
    days[window.day] = { on: true, from: window.from, to: window.to };
  }
  if (!security.signInHours.enabled && security.signInHours.windows.length === 0) {
    for (const day of [1, 2, 3, 4, 5] as Weekday[]) days[day] = { ...DEFAULT_DAY, on: true };
  }
  return {
    hoursOn: security.signInHours.enabled,
    days,
    requireTwoFactor: security.requireTwoFactor,
    byRoster: security.signInByRoster,
    rosterMargin: String(security.signInRosterMarginMinutes),
  };
}

function hoursOf(draft: Draft): SignInHours {
  // Sunday first, as the server keeps them; "00:00" as an end is midnight (00:00–00:00 is the whole day).
  const windows: SignInWindow[] = [...WEEK]
    .sort((a, b) => a - b)
    .filter((day) => draft.days[day].on)
    .map((day) => ({ day, from: draft.days[day].from, to: draft.days[day].to === "00:00" ? "24:00" : draft.days[day].to }));
  return { enabled: draft.hoursOn, windows };
}

/**
 * Roles review 12 + 13, on Staff → Roles: when the role's holders may be
 * signed in (a weekly schedule on the business's clock), and whether they must
 * use two-step verification; with HR switched on, whether they sign in only
 * around their shifts on the roster (HRM P36). Saves on its own (lib/access/role-security.ts),
 * apart from the permissions; the server applies the same rules as any role
 * change and never limits the Owner.
 */
export function RoleSecurityCard({ roleId, frozen }: { roleId: string; frozen: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [security, setSecurity] = useState<RoleSecurity | null>(null);
  const [timeZone, setTimeZone] = useState("UTC");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    // Mounted once per role (the matrix keys it by the role's id), so nothing to reset here.
    let live = true;
    apiClient
      .get<{ security: RoleSecurity; timeZone: string }>(`/api/staff/roles/${roleId}/security`)
      .then((data) => {
        if (!live) return;
        setSecurity(data.security);
        setTimeZone(data.timeZone);
        setDraft(toDraft(data.security));
      })
      .catch((error) => toast.error(describeApiError(error, tSafe("roles.security.loadFailed", "The sign-in rules could not be loaded"))));
    return () => {
      live = false;
    };
  }, [roleId, tSafe]);

  const dayNames = useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });
    // 2023-01-01 was a Sunday.
    return Object.fromEntries(WEEK.map((day) => [day, format.format(new Date(Date.UTC(2023, 0, 1 + day)))])) as Record<Weekday, string>;
  }, [locale]);

  if (!security || !draft) {
    return (
      <Card>
        <CardContent className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
          <Loader2 className="h-4 w-4 animate-spin" />
          {tSafe("common.loading", "Loading…")}
        </CardContent>
      </Card>
    );
  }

  const hours = hoursOf(draft);
  const badDay = draft.hoursOn && hours.windows.some((window) => window.from === window.to);
  const noDay = draft.hoursOn && hours.windows.length === 0;
  const margin = Number(draft.rosterMargin);
  const badMargin = draft.byRoster && !(draft.rosterMargin.trim() !== "" && Number.isInteger(margin) && margin >= 0 && margin <= MAX_ROSTER_MARGIN_MINUTES);
  const rosterDirty =
    security.rosterAvailable &&
    (draft.byRoster !== security.signInByRoster || (draft.byRoster && !badMargin && margin !== security.signInRosterMarginMinutes));
  const dirty =
    rosterDirty ||
    draft.requireTwoFactor !== security.requireTwoFactor ||
    JSON.stringify(draft.hoursOn ? hours : { enabled: false }) !==
      JSON.stringify(security.signInHours.enabled ? security.signInHours : { enabled: false });

  const setDay = (day: Weekday, patch: Partial<DayDraft>) =>
    setDraft((current) => (current ? { ...current, days: { ...current.days, [day]: { ...current.days[day], ...patch } } } : current));

  const save = async () => {
    setSaving(true);
    try {
      const { security: saved } = await apiClient.patch<{ security: RoleSecurity }>(`/api/staff/roles/${roleId}/security`, {
        // With the hours off the days are kept as they were, so turning them back on restores them.
        signInHours: draft.hoursOn ? hours : { enabled: false, windows: security.signInHours.windows },
        requireTwoFactor: draft.requireTwoFactor,
        // While HR is off the roster rule is not offered, so it is left as it is.
        ...(security.rosterAvailable ? { signInByRoster: draft.byRoster, ...(draft.byRoster ? { signInRosterMarginMinutes: margin } : {}) } : {}),
        expectedVersion: security.version,
      });
      setSecurity(saved);
      setDraft(toDraft(saved));
      toast.success(tSafe("roles.security.saved", "Sign-in rules saved"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("roles.security.saveFailed", "The sign-in rules could not be saved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4" />
          {tSafe("roles.security.title", "Sign-in security")}
        </CardTitle>
        <CardDescription>
          {tSafe("roles.security.description", "Applies to everyone with this role on their next click. The owner is never limited.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor={`role-2fa-${roleId}`}>{tSafe("roles.security.requireTwoFactor", "Require two-step verification")}</Label>
            <p className="text-muted-foreground text-sm">
              {tSafe(
                "roles.security.requireTwoFactorHint",
                "People with this role must set up an authenticator app. Until they do, they are sent to set it up and can do nothing else.",
              )}
            </p>
            {security.requireTwoFactor && security.holdersWithoutTwoFactor > 0 ? (
              <p className="text-sm text-amber-700 dark:text-amber-400">
                {tSafe("roles.security.holdersWithout", "{count} people with this role have not set it up yet.", {
                  count: security.holdersWithoutTwoFactor,
                })}
              </p>
            ) : null}
          </div>
          <Switch
            id={`role-2fa-${roleId}`}
            checked={draft.requireTwoFactor}
            disabled={frozen}
            onCheckedChange={(checked) => setDraft({ ...draft, requireTwoFactor: checked })}
          />
        </div>

        <div className="space-y-3">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <Label htmlFor={`role-hours-${roleId}`} className="flex items-center gap-1.5">
                <Clock className="h-4 w-4" />
                {tSafe("roles.security.limitHours", "Limit sign-in hours")}
              </Label>
              <p className="text-muted-foreground text-sm">
                {tSafe(
                  "roles.security.limitHoursHint",
                  "Outside these hours they cannot sign in, and an open session ends on its next click. Times are on the clock of the branch each person works at (Settings → Branches); the business's ({timeZone}) for anyone at every branch or at branches on different clocks.",
                  { timeZone },
                )}
              </p>
            </div>
            <Switch
              id={`role-hours-${roleId}`}
              checked={draft.hoursOn}
              disabled={frozen}
              onCheckedChange={(checked) => setDraft({ ...draft, hoursOn: checked })}
            />
          </div>

          {draft.hoursOn ? (
            <div className="divide-y rounded-md border">
              {WEEK.map((day) => {
                const row = draft.days[day];
                const overnight = row.on && row.from !== row.to && row.to !== "00:00" && isOvernight(row);
                return (
                  <div key={day} className="flex flex-wrap items-center gap-3 px-3 py-2">
                    <label className="flex min-w-36 items-center gap-2 text-sm">
                      <Checkbox checked={row.on} disabled={frozen} onCheckedChange={(checked) => setDay(day, { on: checked === true })} />
                      {dayNames[day]}
                    </label>
                    {row.on ? (
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <Input
                          type="time"
                          aria-label={tSafe("roles.security.from", "From")}
                          className="w-32"
                          value={row.from}
                          disabled={frozen}
                          onChange={(event) => setDay(day, { from: event.target.value || "00:00" })}
                        />
                        <span className="text-muted-foreground">–</span>
                        <Input
                          type="time"
                          aria-label={tSafe("roles.security.to", "To")}
                          className="w-32"
                          value={row.to === "24:00" ? "00:00" : row.to}
                          disabled={frozen}
                          onChange={(event) => setDay(day, { to: event.target.value || "00:00" })}
                        />
                        {overnight ? (
                          <span className="text-muted-foreground text-xs">{tSafe("roles.security.nextDay", "ends the next morning")}</span>
                        ) : null}
                      </div>
                    ) : (
                      <span className="text-muted-foreground text-sm">{tSafe("roles.security.closed", "No sign-in")}</span>
                    )}
                  </div>
                );
              })}
            </div>
          ) : null}
          {badDay ? (
            <p className="text-destructive text-sm">{tSafe("roles.security.sameTimes", "A day's start and end cannot be the same time.")}</p>
          ) : null}
          {noDay ? (
            <p className="text-destructive text-sm">{tSafe("roles.security.noDay", "Pick at least one day, or turn sign-in hours off.")}</p>
          ) : null}
        </div>

        {security.rosterAvailable ? (
          <div className="space-y-3" data-testid="role-security-roster">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <Label htmlFor={`role-roster-${roleId}`} className="flex items-center gap-1.5">
                  <CalendarClock className="h-4 w-4" />
                  {tSafe("roles.security.rosterBound", "Sign in only during their shift on the roster")}
                </Label>
                <p className="text-muted-foreground text-sm">
                  {tSafe(
                    "roles.security.rosterBoundHint",
                    "Without a published shift now, and not clocked in, they cannot sign in or switch in at a till with their PIN. A manager's extension of their sign-in still lets them in. The owner is never limited.",
                  )}
                </p>
              </div>
              <Switch
                id={`role-roster-${roleId}`}
                checked={draft.byRoster}
                disabled={frozen}
                onCheckedChange={(checked) => setDraft({ ...draft, byRoster: checked })}
              />
            </div>
            {draft.byRoster ? (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Label htmlFor={`role-roster-margin-${roleId}`}>{tSafe("roles.security.rosterMargin", "Minutes before and after the shift")}</Label>
                <Input
                  id={`role-roster-margin-${roleId}`}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={MAX_ROSTER_MARGIN_MINUTES}
                  step={5}
                  className="w-24"
                  value={draft.rosterMargin}
                  disabled={frozen}
                  onChange={(event) => setDraft({ ...draft, rosterMargin: event.target.value })}
                />
              </div>
            ) : null}
            {badMargin ? (
              <p className="text-destructive text-sm">
                {tSafe("roles.security.rosterMarginBad", "Enter 0 to {max} minutes.", { max: MAX_ROSTER_MARGIN_MINUTES })}
              </p>
            ) : null}
          </div>
        ) : null}

        {!frozen ? (
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={!dirty || saving} onClick={() => setDraft(toDraft(security))}>
              {tSafe("roles.discard", "Discard")}
            </Button>
            <Button type="button" disabled={!dirty || saving || badDay || noDay || badMargin} onClick={() => void save()}>
              {saving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
              {tSafe("common.save", "Save")}
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

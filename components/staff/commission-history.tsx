"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { TeamUserDetail } from "@/lib/access/team-users";
import type { CommissionRateRow } from "@/lib/hr/commission-rates";

interface CommissionData {
  rate: number | null;
  history: CommissionRateRow[];
  today: string;
}

/** "YYYY-MM-DD" as the calendar shows it, for the day itself (no clock involved). */
export function formatCalendarDay(day: string, locale: string): string {
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) return day;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** A day picked in the calendar as "YYYY-MM-DD". */
const dayAsDate = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return y && m && d ? new Date(y, m - 1, d) : undefined;
};

/**
 * The Staff page's "Commission %" (docs/HRM_PLAN.md P28 a, §4.9): the rate and
 * the day it starts (today unless changed), saved on its own, and the
 * history under it. A past day is confirmed first: it changes the commission
 * on the sales since then. Works whatever the HR switch says.
 */
export function CommissionHistory({
  memberId,
  disabled,
  onSaved,
}: {
  memberId: string;
  /** The viewer may not change it (no staff.edit, their own rate, or the person outranks them). */
  disabled: boolean;
  onSaved: (user: TeamUserDetail) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { confirm } = useConfirmation();
  const requestKey = useRequestKey("commission");
  const [data, setData] = useState<CommissionData | null>(null);
  const [rate, setRate] = useState("");
  const [from, setFrom] = useState("");
  const [busy, setBusy] = useState(false);

  const adopt = useCallback((next: CommissionData) => {
    setData(next);
    setRate(next.rate === null ? "" : String(next.rate));
    setFrom(next.today);
  }, []);

  useEffect(() => {
    void apiClient
      .get<CommissionData>(`/api/staff/${memberId}/commission`)
      .then(adopt)
      .catch((error) => toast.error(describeApiError(error, tSafe("team.commissionHistory.loadFailed", "The commission history could not be loaded"))));
  }, [adopt, memberId, tSafe]);

  if (!data) {
    return (
      <div className="grid gap-1.5">
        <Label>{tSafe("team.fields.commissionRate", "Commission %")}</Label>
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const value = rate.trim() === "" ? null : Number(rate);
  const valid = (value === null || (Number.isFinite(value) && value >= 0 && value <= 100)) && /^\d{4}-\d{2}-\d{2}$/.test(from);
  const onToday = data.rate === value && from === data.today;
  const backdated = from < data.today;
  const words = (entry: number | null) => (entry === null ? tSafe("team.commissionHistory.none", "None") : `${Number(entry.toFixed(2))}%`);

  const save = async () => {
    if (backdated) {
      const confirmed = await confirm({
        title: tSafe("team.commissionHistory.backdateTitle", "Change commission from a past day?"),
        description: tSafe(
          "team.commissionHistory.backdateBody",
          "This changes the commission on every sale since {day}. Sales already in an approved pay run cannot be changed.",
          { day: formatCalendarDay(from, locale) },
        ),
        confirmText: tSafe("team.commissionHistory.backdateConfirm", "Change it"),
        cancelText: tSafe("common.cancel", "Cancel"),
      });
      if (!confirmed) return;
    }
    setBusy(true);
    try {
      const result = await apiClient.post<CommissionData & { user: TeamUserDetail }>(
        `/api/staff/${memberId}/commission`,
        { rate: value, effectiveFrom: from, confirmBackdated: backdated },
        { headers: { "Idempotency-Key": requestKey.current() } },
      );
      requestKey.settle();
      adopt(result);
      onSaved(result.user);
      toast.success(tSafe("team.commissionHistory.saved", "Commission saved"));
    } catch (error) {
      requestKey.settle(error);
      toast.error(describeApiError(error, tSafe("team.commissionHistory.saveFailed", "The commission was not saved")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-1.5" data-testid="commission-history">
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="member-commission">{tSafe("team.fields.commissionRate", "Commission %")}</Label>
          <Input
            id="member-commission"
            type="number"
            inputMode="decimal"
            min={0}
            max={100}
            step="0.01"
            dir="ltr"
            className="w-32"
            value={rate}
            disabled={disabled || busy}
            placeholder="0"
            onChange={(event) => setRate(event.target.value)}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="member-commission-from">{tSafe("team.commissionHistory.from", "From")}</Label>
          <DateField id="member-commission-from" value={from} onChange={setFrom} disabled={disabled || busy} yearPicker endMonth={dayAsDate(data.today)} className="w-44" />
        </div>
        <Button type="button" variant="outline" disabled={disabled || busy || !valid || onToday} onClick={() => void save()}>
          {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
          {tSafe("team.commissionHistory.save", "Save rate")}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {tSafe("team.fields.commissionHint", "Of net sales (after returns, before tax) on the sales they are named salesperson on. Leave empty for none.")}{" "}
        {tSafe("team.commissionHistory.hint", "A sale keeps the rate of the day it was sold.")}
      </p>
      {data.history.length > 0 ? (
        <div className="mt-1 rounded-md border">
          <p className="border-b px-3 py-1.5 text-xs font-medium text-muted-foreground">{tSafe("team.commissionHistory.title", "Rate history")}</p>
          <ul className="max-h-40 divide-y overflow-y-auto text-sm">
            {data.history.map((entry) => (
              <li key={entry.effectiveFrom} className="flex items-center justify-between gap-3 px-3 py-1.5">
                <span className="tabular-nums">{words(entry.rate)}</span>
                <span className="text-xs text-muted-foreground">
                  {tSafe("team.commissionHistory.since", "from {day}", { day: formatCalendarDay(entry.effectiveFrom, locale) })}
                  {entry.setByName ? ` · ${tSafe("team.commissionHistory.by", "by {name}", { name: entry.setByName })}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

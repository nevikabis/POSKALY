"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FilterField } from "@/components/common/filters-bar";
import { useDayLabel } from "@/components/common/use-day-label";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { hGet, hPost } from "@/lib/hotel/hotel-api";
import { dayToLocalDate } from "@/lib/dates/date-filter";
import type { HotelCan } from "@/lib/hotel/hotel-sections";
import type { NightAuditRun } from "./front-office-view";
import type { AuditReview, NightAuditStatus } from "./minibar-view";

/**
 * BT Wave 3 Lane H6 (D-790): the front desk's night audit runs (front-desk-section.tsx shows it under its board).
 *
 * HC lane D (D-813, HC-13, Q7, Q11):
 * - where the audit stands: the last night audited and a warning when it is behind (the nights the server missed);
 * - "Run night audit" audits every night not audited yet, in order, up to the night due now, or up to a night the desk picks
 *   (a night already audited is audited again: nothing posts twice);
 * - a run `done_with_failures` lists its failures and "Try again" retries only those;
 * - the review list: bookings the first catch-up found more than 3 days past arrival, each decided with a reason (a no-show,
 *   or keep once its arrival was moved). Running, retrying and deciding need `hotel.front_desk` or `hotel.folio` (deciding
 *   also `hotel.reserve`).
 */
export function NightAuditPanel({ can, onChanged }: { can: HotelCan; onChanged: () => void }) {
  const t = useTranslations("hotel.frontOffice.audit");
  const d = useTranslations("hotelDaily.audit");
  const s = useTranslations("hotelDaily.scheduler");
  const dayLabel = useDayLabel();
  const [runs, setRuns] = useState<NightAuditRun[]>([]);
  const [status, setStatus] = useState<NightAuditStatus | null>(null);
  const [reviews, setReviews] = useState<AuditReview[]>([]);
  const [night, setNight] = useState("");
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const mayRun = can.frontDesk || can.folio;

  const load = useCallback(async () => {
    try {
      const [list, standing, review] = await Promise.all([
        hGet<{ runs: NightAuditRun[] }>("/night-audits", { limit: 7 }),
        hGet<NightAuditStatus>("/night-audits/status").catch(() => null),
        hGet<{ reviews: AuditReview[] }>("/night-audit-reviews").catch(() => ({ reviews: [] as AuditReview[] })),
      ]);
      setRuns(list.runs);
      setStatus(standing);
      setReviews(review.reviews);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [t]);
  useEffect(() => void load(), [load]);

  const act = async (work: () => Promise<void>, failed: string) => {
    setBusy(true);
    try {
      await work();
      onChanged();
      await load();
    } catch (error) {
      toast.error(describeApiError(error, failed));
    } finally {
      setBusy(false);
    }
  };

  const runNow = () =>
    act(async () => {
      const run = await hPost<NightAuditRun>("/night-audits", night ? { night } : {});
      toast.success(t("ran", { night: run.auditNight, nights: run.nightsPosted, noShows: run.noShows }));
    }, t("runFailed"));
  const retry = (id: string) =>
    act(async () => {
      const run = await hPost<NightAuditRun>(`/night-audits/${id}/retry`, {});
      toast.success(run.status === "done" ? d("retried") : d("stillFailing", { count: run.failures.length }));
    }, d("retryFailed"));
  const decide = (review: AuditReview, decision: "no_show" | "keep") =>
    act(async () => {
      await hPost<AuditReview>(`/night-audit-reviews/${review.id}/decide`, { decision, reason: (reasons[review.id] ?? "").trim() });
      toast.success(d(decision === "no_show" ? "markedNoShow" : "kept", { number: review.number }));
    }, d("decideFailed"));

  const variant = (run: NightAuditRun) => (run.status === "done" ? "success" : run.status === "done_with_failures" ? "warning" : "info");

  return (
    <div className="space-y-3" data-testid="hotel-night-audits">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-body font-semibold text-ink">{t("title")}</h3>
        {mayRun ? (
          <div className="flex flex-wrap items-center gap-2">
            <FilterField id="hotel-audit-night" label={d("chooseNight")} hideLabel>
              <DateField id="hotel-audit-night" clearable className="w-44" placeholder={d("chooseNight")} value={night} disableAfter={status?.dueNight ? dayToLocalDate(status.dueNight) : undefined} onChange={setNight} />
            </FilterField>
            <Button variant="secondary" disabled={busy} onClick={() => void runNow()}>
              {night ? d("runNight", { night }) : t("runNow")}
            </Button>
          </div>
        ) : null}
      </div>
      {status ? (
        <p className={status.behind > 0 ? "text-small text-status-warning-ink" : "text-small text-ink-3"} data-testid="hotel-night-audit-standing">
          {status.lastNight ? d("lastNight", { night: dayLabel(status.lastNight) }) : d("never")} {status.behind > 0 ? d("behind", { count: status.behind, due: dayLabel(status.dueNight) }) : d("upToDate")}
        </p>
      ) : null}
      {/* Hotel port T2 (B7): the scheduled audit needs an outside cron for /api/cron/port-jobs; say so when it is not running. */}
      {status?.scheduler?.stale ? (
        <p className="text-small text-status-warning-ink" data-testid="hotel-night-audit-scheduler-off">
          {status.scheduler.lastRunAt ? s("offSince", { at: status.scheduler.lastRunAt.slice(0, 16).replace("T", " ") }) : s("off")}
        </p>
      ) : null}
      {runs.length === 0 ? (
        <EmptyState kind="empty" variant="inline" title={t("none")} />
      ) : (
        <ul className="divide-y divide-border rounded-card border border-border bg-card text-small shadow-card">
          {runs.map((run) => (
            <li key={run.id} className="flex flex-col gap-1 px-3 py-2">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{t("night", { night: dayLabel(run.auditNight) })}</span>
                <Badge variant={variant(run)}>{run.status === "done_with_failures" ? d("withFailures") : t(`statuses.${run.status}`)}</Badge>
                <span className="text-ink-3">{t(`triggers.${run.trigger}`)}</span>
                {run.retries ? <span className="text-ink-3">{d("retries", { count: run.retries })}</span> : null}
              </span>
              <span className="text-ink-3">{t("line", { stays: run.stays, nights: run.nightsPosted, noShows: run.noShows })}</span>
              {run.noShowNumbers.length ? <span className="text-ink-3">{t("noShowList", { numbers: run.noShowNumbers.join(", ") })}</span> : null}
              {run.reviewNumbers?.length ? <span className="text-ink-3">{d("reviewList", { numbers: run.reviewNumbers.join(", ") })}</span> : null}
              {run.failures.map((failure) => (
                <span key={`${failure.number}-${failure.step ?? ""}`} className="text-status-warning-ink">
                  {failure.number}: {failure.error}
                </span>
              ))}
              {run.status === "done_with_failures" && mayRun ? (
                <span>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void retry(run.id)}>
                    {d("retry")}
                  </Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {reviews.length ? (
        <div className="space-y-2" data-testid="hotel-night-audit-reviews">
          <h4 className="text-body font-semibold text-ink">{d("reviewsTitle", { count: reviews.length })}</h4>
          <p className="text-small text-ink-3">{d("reviewsHelp")}</p>
          <ul className="divide-y divide-border rounded-card border border-border text-small bg-card shadow-card">
            {reviews.map((review) => (
              <li key={review.id} className="flex flex-col gap-2 px-3 py-2">
                <span>
                  <span className="font-medium">{review.number}</span> · {review.bookerName} · {d("arrival", { day: review.arrival })}
                </span>
                {can.reserve && mayRun ? (
                  <span className="flex flex-wrap items-center gap-2">
                    <Input className="w-64" placeholder={d("reason")} value={reasons[review.id] ?? ""} onChange={(event) => setReasons((all) => ({ ...all, [review.id]: event.target.value }))} />
                    <Button size="sm" variant="secondary" disabled={busy || !(reasons[review.id] ?? "").trim()} onClick={() => void decide(review, "no_show")}>
                      {d("noShow")}
                    </Button>
                    <Button size="sm" variant="ghost" disabled={busy || !(reasons[review.id] ?? "").trim()} onClick={() => void decide(review, "keep")}>
                      {d("keep")}
                    </Button>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

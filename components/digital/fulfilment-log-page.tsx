"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { KeyRound } from "@/components/icons/i/key-round";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { DeliveryLog, DeliveryPayloadDrawer, DELIVERY_STATES, type DeliveryFilters, type DeliveryRow } from "@/components/patterns/delivery-log";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { getFulfilment, listFulfilments, resendFulfilment, type LogDetail, type LogRow } from "./digital-client";
import { DigitalTabs, PAGE_CLASS } from "./parts";
import { EVENT_WORDS } from "./statuses";
import { formatWhen, type Load } from "./use-load";

const RESPONSE_OK = /^2\d\d$|^ok$|^sent$/;

/**
 * DG5 Fulfilment log (Products -> Digital goods -> Fulfilment), archetype A1 holding K6 `DeliveryLog` with its chart: every
 * delivery of a code, link, top-up or credit, with its tries, newest first; a revocation is its own row. A row opens the payload
 * drawer (the request with the code masked, the answer, the delivery's other tries). Resend needs `digital.fulfil`
 * (`canResend`); reading needs `digital.manage`. A delivery that stops after its sixth try raises a notification (server side).
 */
export function FulfilmentLogPage({ canResend }: { canResend: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [filters, setFilters] = useState<DeliveryFilters>({ search: "", status: "all", range: "30d" });
  const [load, setLoad] = useState<Load<Awaited<ReturnType<typeof listFulfilments>>>>({ state: "loading" });
  const [live, setLive] = useState(false);
  const [open, setOpen] = useState<LogDetail | null>(null);

  const refresh = useCallback(
    (quiet = false) => {
      if (!quiet) setLoad({ state: "loading" });
      listFulfilments({ ...(filters.search.trim() ? { search: filters.search.trim() } : {}), status: filters.status, range: filters.range })
        .then((data) => setLoad({ state: "ready", data }))
        .catch((error) => setLoad({ state: "error", message: describeApiError(error, tSafe("cg3Dg.errorTitle", "Could not load this")) }));
    },
    [filters, tSafe],
  );
  useEffect(() => {
    const timer = setTimeout(() => refresh(false), 200);
    return () => clearTimeout(timer);
  }, [refresh]);

  const rows: LogRow[] = load.state === "ready" ? load.data.items : [];
  const toRow = (row: LogRow): DeliveryRow => ({
    id: row.id,
    at: formatWhen(row.at, locale),
    atTitle: new Date(row.at).toISOString(),
    state: row.state,
    event: row.event,
    destination: row.destination,
    ...(row.response ? { response: row.response, responseFailed: !RESPONSE_OK.test(row.response) } : {}),
    ...(row.durationMs !== null ? { durationMs: row.durationMs } : {}),
    tries: row.tries,
    maxTries: row.maxTries,
  });

  const resend = async (ids: string[]) => {
    // Rows are attempts; the server resends the delivery each belongs to, once.
    const fulfilments = [...new Set(ids.map((id) => rows.find((row) => row.id === id)?.fulfilmentId).filter((id): id is string => Boolean(id)))];
    try {
      for (const id of fulfilments) await resendFulfilment(id);
      toast.success(tSafe("cg3Dg.log.resent", "{n, plural, one {# delivery} other {# deliveries}} queued to send again", { n: fulfilments.length }));
      refresh(true);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("cg3Dg.log.resendFailed", "The delivery was not sent again")));
    }
  };

  const openRow = async (row: DeliveryRow) => {
    try {
      setOpen(await getFulfilment(row.id));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("cg3Dg.errorTitle", "Could not load this")));
    }
  };

  const counts = load.state === "ready" ? load.data.counts : {};
  const chart = load.state === "ready" ? load.data.chart : undefined;
  const lowPools = 0;

  return (
    <div className={PAGE_CLASS} data-testid="fulfilment-log-page">
      <PageHeader title={tSafe("cg3Dg.title", "Digital goods")} description={tSafe("cg3Dg.description", "Codes, downloads and top-ups delivered after a sale.")} />
      <DigitalTabs active="fulfilments" lowPools={lowPools} />
      <DeliveryLog
        rows={rows.map(toRow)}
        {...(chart ? { chart: { buckets: chart.buckets, legend: tSafe("cg3Dg.log.legend", "{ok} delivered · {failed} failed", { ok: chart.delivered, failed: chart.failed }) } } : {})}
        filters={filters}
        onFiltersChange={setFilters}
        statusOptions={[
          { id: "all", label: tSafe("cg3Dg.log.all", "All"), count: counts.all ?? 0 },
          { id: "delivered", label: tSafe("cg3Dg.log.delivered", "Delivered"), count: counts.delivered ?? 0 },
          { id: "failed", label: tSafe("cg3Dg.log.failed", "Failed"), count: (counts.failed ?? 0) + (counts.retrying ?? 0) },
          { id: "stopped", label: tSafe("cg3Dg.log.stopped", "Stopped"), count: counts.stopped ?? 0 },
        ]}
        live={live}
        onLiveChange={setLive}
        onRefresh={() => refresh(true)}
        onOpen={(row) => void openRow(row)}
        {...(canResend ? { onResend: resend } : {})}
        state={load.state === "loading" ? "loading" : load.state === "error" ? "error" : "ready"}
        onRetry={() => refresh(false)}
        empty={<EmptyState kind="empty" icon={<KeyRound />} title={tSafe("cg3Dg.log.none", "No deliveries yet")} description={tSafe("cg3Dg.log.noneHelp", "Deliveries appear after the first sale of a digital product.")} />}
        filteredEmpty={<EmptyState kind="filtered" title={tSafe("cg3Dg.noMatch", "Nothing matches")} primary={<Button variant="outline" onClick={() => setFilters({ search: "", status: "all", range: "30d" })}>{tSafe("cg3Dg.clearFilters", "Clear filters")}</Button>} />}
      />
      {open ? (
        <DeliveryPayloadDrawer
          open
          onOpenChange={(next) => !next && setOpen(null)}
          delivery={{ id: open.id, event: EVENT_WORDS[open.event] ?? open.event, state: open.state, atDisplay: formatWhen(open.at, locale), destination: open.destination, tryOf: tSafe("cg3Dg.log.tryOf", "{n} of {max}", { n: open.tries, max: open.maxTries }), ...(open.nextTryAt ? { nextTry: formatWhen(open.nextTryAt, locale) } : {}), ...(open.signatureHeader ? { signatureHeader: open.signatureHeader } : {}) }}
          request={open.request || tSafe("cg3Dg.log.noRequest", "Nothing was sent over the network (the receipt, the portal or an SMS carries it).")}
          response={open.responseBody || (open.response ?? "")}
          attempts={open.attempts.map((attempt) => ({ id: attempt.id, at: attempt.at, atDisplay: formatWhen(attempt.at, locale), kind: "status" as const, text: `${EVENT_WORDS[attempt.event] ?? attempt.event} · ${attempt.destination}${attempt.response ? ` · ${attempt.response}` : ""}`, status: DELIVERY_STATES[(attempt.state in DELIVERY_STATES ? attempt.state : "pending") as keyof typeof DELIVERY_STATES] }))}
          resendable={canResend && open.resendable}
          {...(canResend && open.resendable ? { onResend: () => resend([open.id]) } : {})}
        />
      ) : null}
    </div>
  );
}

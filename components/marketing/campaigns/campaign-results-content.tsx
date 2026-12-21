"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFormatter } from "next-intl";
import { Download } from "@/components/icons/i/download";
import { Info } from "@/components/icons/i/info";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Mail } from "@/components/icons/i/mail";
import { Smartphone } from "@/components/icons/i/smartphone";
import { Ticket } from "@/components/icons/i/ticket";
import { Users } from "@/components/icons/i/users";
import Link from "@/components/language/link";
import { useReportDownload } from "@/components/accounting/statements/statement-ui";
import { RecordHeader } from "@/components/common/record-header";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { StatusBadge } from "@/components/common/status-badge";
import { TableFrame, TOTAL_ROW } from "@/components/common/table-frame";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DataTable, DateCell, type DataTableColumn, type DataTableFilter } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { CampaignCounts, CampaignRecipientPage, CampaignRecipientRow, CampaignResults } from "@/lib/marketing/campaign-results";
import { CAMPAIGN_RECIPIENT_STATUSES, CAMPAIGN_SKIP_REASONS, MESSAGE_CHANNELS, type MessageChannel } from "@/lib/marketing/marketing-values";
import { MARKETING_BOUNDS } from "@/lib/settings/sections/marketing";
import { useCurrency } from "@/providers/currency-provider";
import { CampaignActions } from "./campaign-actions";
import { useCampaignLabels } from "./campaign-labels";

/** How often the page re-reads a campaign that is waiting or going out. */
const LIVE_REFRESH_MS = 15_000;

/**
 * A campaign's results (docs/CRM_PLAN.md §4.6, P23): what it was, how many it
 * was for and reached on each channel, why anyone was left out, what the
 * texts were billed as, who came back to buy within N days (whoever may read
 * sales; N can be changed here, the default is Settings → Marketing's), and
 * every recipient, filtered by state or channel, with the list as CSV. Every
 * figure is counted from the recipients themselves (lib/marketing/campaign-results.ts).
 */
export function CampaignResultsContent({
  initial,
  initialRecipients,
  canSend = false,
}: {
  initial: CampaignResults;
  initialRecipients: CampaignRecipientPage;
  /** marketing.send: pause, resume and cancel (CRM W3-A). */
  canSend?: boolean;
}) {
  const { tSafe, recipientStatus, skipReason, channel } = useCampaignLabels();
  const format = useFormatter();
  const { formatPrice } = useCurrency();
  const [results, setResults] = useState(initial);
  const [daysInput, setDaysInput] = useState(String(initial.cameBack?.days ?? ""));
  const [loadingDays, setLoadingDays] = useState(false);
  const { campaign } = results;
  const base = `/api/marketing/campaigns/${campaign.id}/results`;

  const failed = useCallback(
    (error: unknown) => toast.error(describeApiError(error, tSafe("marketing.campaigns.results.loadFailed", "The results could not be loaded"))),
    [tSafe],
  );

  // A campaign still waiting or going out is re-read now and then, and after pause, resume or cancel.
  const reload = useCallback(async () => {
    try {
      const data = await apiClient.get<{ results: CampaignResults }>(base, { query: { days: results.cameBack?.days } });
      setResults(data.results);
    } catch (error) {
      failed(error);
    }
  }, [base, failed, results.cameBack?.days]);
  const live = campaign.status === "scheduled" || campaign.status === "sending";
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => void reload(), LIVE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [live, reload]);

  const applyDays = async () => {
    const days = Number(daysInput);
    const { min, max } = MARKETING_BOUNDS.returnWindowDays;
    if (!Number.isInteger(days) || days < min || days > max) {
      toast.error(tSafe("marketing.campaigns.cameBack.daysInvalid", "Enter a whole number of days from {min} to {max}", { min, max }));
      return;
    }
    setLoadingDays(true);
    try {
      const data = await apiClient.get<{ results: CampaignResults }>(base, { query: { days } });
      setResults(data.results);
    } catch (error) {
      failed(error);
    } finally {
      setLoadingDays(false);
    }
  };

  const n = (value: number) => format.number(value);
  const when = (iso: string | null) => (iso ? format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" }) : null);
  const channels = MESSAGE_CHANNELS.filter((value) => results.byChannel[value]);
  const skipped = CAMPAIGN_SKIP_REASONS.filter((reason) => results.total.skipReasons[reason] > 0);

  const meta = [
    campaign.templateName ? tSafe("marketing.campaigns.results.template", "Offer: {name}", { name: campaign.templateName }) : null,
    campaign.createdByName ? tSafe("marketing.campaigns.results.createdBy", "Made by {name}", { name: campaign.createdByName }) : null,
    campaign.scheduledAt && !campaign.startedAt
      ? tSafe("marketing.campaigns.results.scheduledAt", "Goes out {when}", { when: when(campaign.scheduledAt)! })
      : null,
    campaign.startedAt ? tSafe("marketing.campaigns.results.startedAt", "Started {when}", { when: when(campaign.startedAt)! }) : null,
    campaign.finishedAt ? tSafe("marketing.campaigns.results.finishedAt", "Finished {when}", { when: when(campaign.finishedAt)! }) : null,
  ].filter((line): line is string => line !== null);

  const countRow = (label: string, counts: CampaignCounts, total = false) => (
    <TableRow className={total ? TOTAL_ROW : undefined}>
      <TableCell className="font-medium">{label}</TableCell>
      <TableCell className="text-end tabular-nums">{n(counts.chosen)}</TableCell>
      <TableCell className="text-end tabular-nums">{n(counts.sent)}</TableCell>
      <TableCell className="text-end tabular-nums">{n(counts.delivered)}</TableCell>
      <TableCell className="text-end tabular-nums">{n(counts.failed)}</TableCell>
      <TableCell className="text-end tabular-nums">{n(counts.skipped)}</TableCell>
      <TableCell className="text-end tabular-nums">{n(counts.waiting)}</TableCell>
    </TableRow>
  );

  const sms = results.sms;
  const cameBack = results.cameBack;
  const share = cameBack && cameBack.reached > 0 ? format.number(cameBack.customers / cameBack.reached, { style: "percent", maximumFractionDigits: 1 }) : null;

  return (
    <div className="space-y-6" data-testid="campaign-results">
      {/* The way back is the header's arrow, as on every page. */}
      <div className="space-y-4">
        <RecordHeader
          title={campaign.name}
          status={
            <div className="flex flex-wrap items-center gap-1.5">
              <span data-testid="campaign-status">
                <StatusBadge domain="campaign" state={campaign.status} />
              </span>
              {campaign.channels.map((value) => (
                <Badge key={value} variant="outline" className="font-normal">
                  {value === "sms" ? <Smartphone aria-hidden /> : <Mail aria-hidden />}
                  {channel(value)}
                </Badge>
              ))}
            </div>
          }
          meta={meta.length > 0 ? meta.join(" · ") : undefined}
          actions={canSend ? <CampaignActions campaignId={campaign.id} name={campaign.name} status={campaign.status} kind={campaign.kind} onChanged={reload} /> : undefined}
        />
        {campaign.status === "paused" && campaign.pausedReason ? (
          <p className="text-small text-status-warning-ink">
            {campaign.pausedReason === "daily_cap"
              ? tSafe("marketing.campaigns.results.pausedDailyCap", "Paused: the day's SMS limit was reached. It goes on tomorrow morning.")
              : campaign.pausedReason === "coupon"
                ? tSafe("marketing.couponMessages.results.pausedCoupon", "Paused: its coupon is switched off, has ended or is used up. Fix it in Marketing → Coupons, then resume.")
                : tSafe("marketing.campaigns.results.paused", "Paused: {reason}", { reason: campaign.pausedReason })}
          </p>
        ) : null}
      </div>

      <StatStrip data-testid="campaign-figures">
        <StatStripCell
          label={tSafe("marketing.campaigns.figures.people", "Customers chosen")}
          value={n(results.people.chosen)}
          hint={tSafe("marketing.campaigns.figures.peopleReached", "{count} reached", { count: n(results.people.reached) })}
          strong
        />
        <StatStripCell label={tSafe("marketing.campaigns.figures.sent", "Sent")} value={n(results.total.sent)} tone="sky" />
        <StatStripCell label={tSafe("marketing.campaigns.figures.delivered", "Delivered")} value={n(results.total.delivered)} />
        <StatStripCell label={tSafe("marketing.campaigns.figures.failed", "Failed")} value={n(results.total.failed)} tone={results.total.failed > 0 ? "rose" : undefined} />
        <StatStripCell label={tSafe("marketing.campaigns.figures.skipped", "Left out")} value={n(results.total.skipped)} />
        <StatStripCell label={tSafe("marketing.campaigns.figures.waiting", "Not sent yet")} value={n(results.total.waiting)} />
      </StatStrip>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="text-base">{tSafe("marketing.campaigns.byChannel.title", "By channel")}</CardTitle>
            <CardDescription>
              {tSafe("marketing.campaigns.byChannel.hint", "One row per customer and channel: someone sent both an SMS and an email counts on each.")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <TableFrame bare>
              <TableHeader>
                <TableRow>
                  <TableHead>{tSafe("marketing.campaigns.byChannel.channel", "Channel")}</TableHead>
                  <TableHead className="text-end">{tSafe("marketing.campaigns.byChannel.chosen", "Chosen")}</TableHead>
                  <TableHead className="text-end">{tSafe("marketing.campaigns.figures.sent", "Sent")}</TableHead>
                  <TableHead className="text-end">{tSafe("marketing.campaigns.figures.delivered", "Delivered")}</TableHead>
                  <TableHead className="text-end">{tSafe("marketing.campaigns.figures.failed", "Failed")}</TableHead>
                  <TableHead className="text-end">{tSafe("marketing.campaigns.figures.skipped", "Left out")}</TableHead>
                  <TableHead className="text-end">{tSafe("marketing.campaigns.figures.waiting", "Not sent yet")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {channels.map((value) => (
                  <Fragment key={value}>{countRow(channel(value), results.byChannel[value]!)}</Fragment>
                ))}
                {channels.length > 1 ? countRow(tSafe("marketing.campaigns.byChannel.total", "Total"), results.total, true) : null}
              </TableBody>
            </TableFrame>
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="text-base">{tSafe("marketing.campaigns.skipped.title", "Why some were left out")}</CardTitle>
            <CardDescription>
              {tSafe("marketing.campaigns.skipped.hint", "Offers go only to customers who agreed to them, with a working number or address, and not too often.")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {skipped.length === 0 ? (
              <p className="text-muted-foreground rounded-md border border-dashed p-4 text-center text-sm" data-testid="campaign-no-skips">
                {tSafe("marketing.campaigns.skipped.none", "Nobody was left out.")}
              </p>
            ) : (
              <TableFrame bare data-testid="campaign-skip-reasons">
                <TableHeader>
                  <TableRow>
                    <TableHead>{tSafe("marketing.campaigns.skipped.reason", "Reason")}</TableHead>
                    {channels.map((value) => (
                      <TableHead key={value} className="text-end">
                        {channel(value)}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {skipped.map((reason) => (
                    <TableRow key={reason}>
                      <TableCell>{skipReason(reason)}</TableCell>
                      {channels.map((value) => (
                        <TableCell key={value} className="text-end tabular-nums">
                          {n(results.byChannel[value]!.skipReasons[reason])}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </TableFrame>
            )}
          </CardContent>
        </Card>
      </div>

      {sms ? (
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Smartphone className="size-4" aria-hidden />
              {tSafe("marketing.campaigns.sms.title", "SMS parts")}
            </CardTitle>
            <CardDescription>
              {tSafe("marketing.campaigns.sms.hint", "A long text, or one in a script such as Bangla or Arabic, goes as several parts, and the SMS company bills each part.")}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <StatStrip data-testid="campaign-sms-parts">
              <StatStripCell label={tSafe("marketing.campaigns.sms.texts", "Texts sent")} value={n(sms.texts + sms.unknown)} />
              <StatStripCell label={tSafe("marketing.campaigns.sms.parts", "Parts billed")} value={n(sms.parts)} strong />
              <StatStripCell
                label={tSafe("marketing.campaigns.sms.average", "Parts per text")}
                value={sms.texts > 0 ? format.number(sms.parts / sms.texts, { maximumFractionDigits: 1 }) : "—"}
              />
            </StatStrip>
            {sms.unknown > 0 ? (
              <p className="text-muted-foreground text-xs">
                {tSafe("marketing.campaigns.sms.unknown", "{count} texts are not in the parts: their message history has already been cleared.", {
                  count: n(sms.unknown),
                })}
              </p>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <Card className="min-w-0" data-testid="campaign-came-back">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Users className="size-4" aria-hidden />
            {tSafe("marketing.campaigns.cameBack.title", "Came back")}
          </CardTitle>
          <CardDescription>
            {tSafe("marketing.campaigns.cameBack.hint", "Customers who bought at least once within the days after their message.")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {!cameBack ? (
            <p className="text-muted-foreground rounded-md border border-dashed p-4 text-center text-sm" data-testid="campaign-came-back-hidden">
              {tSafe("marketing.campaigns.cameBack.noPermission", "You need the permission to view sales to see who came back.")}
            </p>
          ) : (
            <>
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void applyDays();
                }}
              >
                <div className="space-y-1">
                  <Label htmlFor="came-back-days">{tSafe("marketing.campaigns.cameBack.days", "Days after the message")}</Label>
                  <Input
                    id="came-back-days"
                    type="number"
                    inputMode="numeric"
                    min={MARKETING_BOUNDS.returnWindowDays.min}
                    max={MARKETING_BOUNDS.returnWindowDays.max}
                    className="w-28"
                    value={daysInput}
                    onChange={(event) => setDaysInput(event.target.value)}
                  />
                </div>
                <Button type="submit" variant="secondary" size="sm" disabled={loadingDays}>
                  {loadingDays ? <Loader2 className="size-4 animate-spin" /> : null}
                  {tSafe("marketing.campaigns.cameBack.apply", "Show")}
                </Button>
              </form>
              <StatStrip>
                <StatStripCell label={tSafe("marketing.campaigns.cameBack.reached", "Reached")} value={n(cameBack.reached)} />
                <StatStripCell
                  label={tSafe("marketing.campaigns.cameBack.customers", "Came back within {days} days", { days: cameBack.days })}
                  value={n(cameBack.customers)}
                  hint={share ? tSafe("marketing.campaigns.cameBack.share", "{share} of those reached", { share }) : undefined}
                  strong
                />
                <StatStripCell label={tSafe("marketing.campaigns.cameBack.sales", "Their sales")} value={n(cameBack.sales)} />
                <StatStripCell label={tSafe("marketing.campaigns.cameBack.total", "Sales total")} value={formatPrice(cameBack.total)} />
              </StatStrip>
              <p className="text-muted-foreground flex items-start gap-1.5 text-xs">
                <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span>
                  {tSafe("marketing.campaigns.cameBack.notProof", "This does not prove they came because of the message.")}
                  {cameBack.open
                    ? ` ${tSafe("marketing.campaigns.cameBack.open", "Some customers' days are not over yet, so these figures can still grow.")}`
                    : null}
                </span>
              </p>
            </>
          )}
        </CardContent>
      </Card>

      {results.coupon ? <CouponUsed coupon={results.coupon} labels={{ tSafe }} /> : null}

      <RecipientList campaignId={campaign.id} campaignChannels={channels} initial={initialRecipients} labels={{ tSafe, recipientStatus, skipReason, channel }} />
    </div>
  );
}

type Labels = Pick<ReturnType<typeof useCampaignLabels>, "tSafe" | "recipientStatus" | "skipReason" | "channel">;

/**
 * "Used the code" (docs/CRM_PLAN.md §4.10, W4-A): the coupon the campaign's
 * words carried and who of those it reached used it. The uses need the
 * permission to view sales (P11), as "Came back" does.
 */
function CouponUsed({ coupon, labels: { tSafe } }: { coupon: NonNullable<CampaignResults["coupon"]>; labels: Pick<Labels, "tSafe"> }) {
  const format = useFormatter();
  const { formatPrice } = useCurrency();
  const n = (value: number) => format.number(value);
  const used = coupon.used;
  return (
    <Card className="min-w-0" data-testid="campaign-coupon-used">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Ticket className="size-4" aria-hidden />
          {tSafe("marketing.couponMessages.results.title", "Used the code")}
        </CardTitle>
        <CardDescription>
          {[
            coupon.name ?? tSafe("marketing.couponMessages.results.deleted", "A coupon deleted since"),
            coupon.perPerson
              ? tSafe("marketing.couponMessages.results.perPerson", "a separate code for each person ({count} made)", { count: n(coupon.codesMade) })
              : coupon.code
                ? tSafe("marketing.couponMessages.results.shared", "shared code {code}", { code: coupon.code })
                : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {!used ? (
          <p className="text-muted-foreground rounded-md border border-dashed p-4 text-center text-sm" data-testid="campaign-coupon-used-hidden">
            {tSafe("marketing.couponMessages.results.noPermission", "You need the permission to view sales to see who used the code.")}
          </p>
        ) : (
          <>
            <StatStrip>
              <StatStripCell label={tSafe("marketing.couponMessages.results.customers", "Customers who used it")} value={n(used.customers)} strong />
              <StatStripCell label={tSafe("marketing.couponMessages.results.uses", "Uses")} value={n(used.uses)} />
              <StatStripCell label={tSafe("marketing.couponMessages.results.discount", "Discount given")} value={formatPrice(used.discount)} />
              <StatStripCell label={tSafe("marketing.couponMessages.results.sales", "Their sales total")} value={formatPrice(used.salesTotal)} />
            </StatStrip>
            <p className="text-muted-foreground flex items-start gap-1.5 text-xs">
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>
                {tSafe(
                  "marketing.couponMessages.results.hint",
                  "A code made for this campaign, or the shared code used by someone it reached after their message. A voided sale or a full return gives the use back.",
                )}
              </span>
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Who the campaign went to, a page at a time, filtered by state or channel, with the same filter as CSV. */
function RecipientList({
  campaignId,
  campaignChannels,
  initial,
  labels,
}: {
  campaignId: string;
  campaignChannels: MessageChannel[];
  initial: CampaignRecipientPage;
  labels: Labels;
}) {
  const { tSafe, recipientStatus, skipReason, channel } = labels;
  const [page, setPage] = useState(initial);
  const [filters, setFilters] = useState<Record<string, string>>({ status: "all", channel: "all" });
  const [loading, setLoading] = useState(false);
  const first = useRef(true);
  const endpoint = `/api/marketing/campaigns/${campaignId}/results`;

  const query = useMemo(() => {
    const out: Record<string, string> = {};
    if (filters.status !== "all") out.status = filters.status;
    if (filters.channel !== "all") out.channel = filters.channel;
    return out;
  }, [filters]);
  const { busy, download } = useReportDownload(`${endpoint}/export`, query);

  const load = useCallback(
    async (pageNumber: number) => {
      setLoading(true);
      try {
        const data = await apiClient.get<{ recipients: CampaignRecipientPage }>(`${endpoint}/recipients`, { query: { ...query, page: pageNumber } });
        setPage(data.recipients);
      } catch (error) {
        toast.error(describeApiError(error, tSafe("marketing.campaigns.results.loadFailed", "The results could not be loaded")));
      } finally {
        setLoading(false);
      }
    },
    [endpoint, query, tSafe],
  );

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    void load(1);
  }, [load]);

  const tableFilters = useMemo<DataTableFilter[]>(
    () => [
      {
        id: "status",
        label: tSafe("marketing.campaigns.recipients.status", "Status"),
        type: "select",
        options: [
          { label: tSafe("marketing.campaigns.filter.all", "All"), value: "all" },
          ...CAMPAIGN_RECIPIENT_STATUSES.map((value) => ({ label: recipientStatus(value), value })),
        ],
      },
      ...(campaignChannels.length > 1
        ? [
            {
              id: "channel",
              label: tSafe("marketing.campaigns.byChannel.channel", "Channel"),
              type: "select" as const,
              options: [
                { label: tSafe("marketing.campaigns.filter.all", "All"), value: "all" },
                ...campaignChannels.map((value) => ({ label: channel(value), value })),
              ],
            },
          ]
        : []),
    ],
    [campaignChannels, channel, recipientStatus, tSafe],
  );

  const columns = useMemo<DataTableColumn<CampaignRecipientRow & { key: string }>[]>(
    () => [
      {
        id: "customer",
        header: tSafe("marketing.campaigns.recipients.customer", "Customer"),
        cell: (row) => (
          <Link href={`/customers/${row.customerId}`} className="font-medium hover:underline" onClick={(event) => event.stopPropagation()}>
            {row.customerName}
          </Link>
        ),
      },
      {
        id: "to",
        header: tSafe("marketing.campaigns.recipients.to", "Sent to"),
        cell: (row) => (
          <span className="flex items-center gap-1.5 text-sm">
            {row.channel === "sms" ? <Smartphone className="size-4" aria-hidden /> : <Mail className="size-4" aria-hidden />}
            <span>
              {channel(row.channel)}
              <span className="text-muted-foreground block text-xs">{row.to ?? tSafe("marketing.campaigns.recipients.noAddress", "None on file")}</span>
            </span>
          </span>
        ),
      },
      {
        id: "status",
        header: tSafe("marketing.campaigns.recipients.status", "Status"),
        cell: (row) => (
          <span className="text-small">
            <StatusBadge domain="campaignRecipient" state={row.status} look="cell" />
            {row.skipReason ? <span className="text-muted-foreground block text-xs">{skipReason(row.skipReason)}</span> : null}
            {row.error ? <span className="text-muted-foreground block max-w-[16rem] text-xs">{row.error}</span> : null}
          </span>
        ),
      },
      {
        id: "queuedAt",
        header: tSafe("marketing.campaigns.recipients.queuedAt", "Sent at"),
        className: "hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
        cell: (row) => <DateCell date={row.queuedAt} format="medium" />,
      },
      {
        id: "updatedAt",
        header: tSafe("marketing.campaigns.recipients.updatedAt", "Last change"),
        className: "hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
        cell: (row) => <DateCell date={row.updatedAt} format="medium" />,
      },
    ],
    [channel, skipReason, tSafe],
  );

  const rows = useMemo(() => page.rows.map((row) => ({ ...row, key: `${row.customerId}:${row.channel}` })), [page.rows]);

  return (
    <div data-testid="campaign-recipients">
      <DataTable
        data={rows}
        columns={columns}
        keyField="key"
        isLoading={loading}
        loadingMode="rows"
        title={tSafe("marketing.campaigns.recipients.title", "Recipients")}
        filters={tableFilters}
        filterValues={filters}
        onFilterChange={(id, value) => setFilters((current) => ({ ...current, [id]: value }))}
        toolbarActions={[
          {
            id: "csv",
            label: busy ? tSafe("marketing.campaigns.recipients.downloading", "Preparing the file…") : tSafe("marketing.campaigns.recipients.csv", "CSV"),
            icon: <Download className="h-4 w-4" />,
            variant: "outline",
            disabled: busy !== null || page.total === 0,
            onClick: () => void download("csv"),
          },
        ]}
        pagination={{ page: page.page, pageSize: page.pageSize, total: page.total, totalPages: Math.max(1, Math.ceil(page.total / page.pageSize)) }}
        onPageChange={(next) => void load(next)}
        emptyMessage={tSafe("marketing.campaigns.recipients.empty", "Nobody here.")}
        emptyDescription={tSafe("marketing.campaigns.recipients.emptyHint", "The list is fixed when the campaign starts sending.")}
      />
    </div>
  );
}

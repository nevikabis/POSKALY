"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { SlidersHorizontal } from "@/components/icons/i/sliders-horizontal";
import { Star } from "@/components/icons/i/star";
import Link from "@/components/language/link";
import { StatStrip, StatStripCell, StatStripSkeleton } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import type { CustomerTabContext } from "@/components/customers/customer-tabs";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError, refusalMessage } from "@/lib/api/client";
import type { LoyaltyRow, LoyaltySummary } from "@/lib/loyalty/loyalty";
import { cn } from "@/lib/utils";
import { useCurrencyFormatter } from "@/providers/currency-provider";

type History = { rows: LoyaltyRow[]; next: string | null };
type Direction = "add" | "remove";

/**
 * A customer's loyalty points (L1): the balance and what it pays, the tier
 * and the next one, lifetime points, and every movement newest first. With
 * `loyalty.adjust` points are added or taken off by hand, always with a
 * reason, never on an archived customer; earning and spending happen on
 * sales, never here.
 */
export function CustomerLoyaltyTab({ customer, permissions, refresh }: CustomerTabContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const canAdjust = hasPermission(permissions, "loyalty.adjust");
  const canViewSales = hasPermission(permissions, "sales.view");

  const [summary, setSummary] = useState<LoyaltySummary | null>(null);
  const [rows, setRows] = useState<LoyaltyRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const fp = useCurrencyFormatter(summary?.currency);

  const [adjustOpen, setAdjustOpen] = useState(false);
  const [direction, setDirection] = useState<Direction>("add");
  const [points, setPoints] = useState<number | undefined>(undefined);
  const [reason, setReason] = useState("");
  const [requestKey, setRequestKey] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await apiClient.get<{ summary: LoyaltySummary; history: History }>(`/api/loyalty/customers/${customer.id}`);
      setSummary(data.summary);
      setRows(data.history.rows);
      setNext(data.history.next);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("loyalty.loadFailed", "Loyalty points could not be loaded")));
    }
  }, [customer.id, tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = async () => {
    if (!next) return;
    setLoadingMore(true);
    try {
      const data = await apiClient.get<{ history: History }>(`/api/loyalty/customers/${customer.id}`, { query: { before: next } });
      setRows((current) => [...current, ...data.history.rows]);
      setNext(data.history.next);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("loyalty.loadFailed", "Loyalty points could not be loaded")));
    } finally {
      setLoadingMore(false);
    }
  };

  const openAdjust = () => {
    setDirection("add");
    setPoints(undefined);
    setReason("");
    // One key per attempt: a double click or a retry moves the points once.
    setRequestKey(`loyalty-${crypto.randomUUID()}`);
    setAdjustOpen(true);
  };

  const available = Math.max(0, summary?.balance ?? 0);
  const pointsValid = !!points && points > 0 && Number.isInteger(points) && (direction === "add" || points <= available);

  const submitAdjust = async () => {
    if (!pointsValid || !points || !reason.trim()) return;
    setSaving(true);
    try {
      await apiClient.post(
        `/api/loyalty/customers/${customer.id}/adjust`,
        { points: direction === "add" ? points : -points, reason: reason.trim() },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(
        direction === "add"
          ? tSafe("loyalty.adjust.added", "{points} points added", { points: format.number(points) })
          : tSafe("loyalty.adjust.removed", "{points} points taken off", { points: format.number(points) }),
      );
      setAdjustOpen(false);
      await Promise.all([load(), refresh()]);
    } catch (error) {
      toast.error(refusalMessage(error) ?? describeApiError(error, tSafe("loyalty.adjust.failed", "The points were not changed")));
    } finally {
      setSaving(false);
    }
  };

  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" });
  const pts = (value: number) => format.number(value);

  const kindLabel = (row: LoyaltyRow): string => {
    switch (row.kind) {
      case "earn":
        return tSafe("loyalty.kind.earn", "Earned");
      case "redeem":
        return tSafe("loyalty.kind.redeem", "Spent");
      case "reverse":
        return row.reverses === "redeem" ? tSafe("loyalty.kind.givenBack", "Given back") : tSafe("loyalty.kind.takenBack", "Taken back");
      case "expire":
        return tSafe("customers.loyalty.expiry.kind", "Expired");
      default:
        return tSafe("loyalty.kind.adjust", "Adjusted");
    }
  };

  const reference = (row: LoyaltyRow): ReactNode => {
    if (row.returnNumber) return <span className="font-mono text-xs">{row.returnNumber}</span>;
    if (row.saleNumber && row.saleId && canViewSales) {
      return (
        <Link href={`/sales/${row.saleId}`} className="font-mono text-xs underline-offset-4 hover:underline">
          {row.saleNumber}
        </Link>
      );
    }
    return row.saleNumber ? <span className="font-mono text-xs">{row.saleNumber}</span> : "—";
  };

  const ptsSuffix = <span className="ms-1 text-xs font-normal text-muted-foreground">{tSafe("loyalty.pts", "pts")}</span>;

  return (
    <div className="space-y-4">
      {summary && !summary.enabled ? (
        <div className="rounded-xl border border-status-warning-line bg-status-warning-soft px-4 py-3 text-sm text-status-warning-ink">
          {tSafe("loyalty.disabled", "Loyalty is switched off: sales earn no points and points cannot be spent. Points already held are kept.")}
        </div>
      ) : null}

      {/* One strip, as the Purchases and Statement tabs' figures (components/common/stat-strip.tsx). */}
      {!summary ? (
        <StatStripSkeleton items={4} />
      ) : (
        <StatStrip>
          <StatStripCell
            label={tSafe("loyalty.summary.balance", "Points balance")}
            value={
              <>
                {pts(summary.balance)}
                {ptsSuffix}
              </>
            }
            tone={summary.balance < 0 ? "rose" : undefined}
            // CRM 2 P33: when the points run out unless the customer earns or spends some first.
            hint={
              summary.expiresAt
                ? tSafe("customers.loyalty.expiry.expiresOn", "Expire on {date}", {
                    date: format.dateTime(new Date(summary.expiresAt), { dateStyle: "medium" }),
                  })
                : undefined
            }
          />
          <StatStripCell
            label={tSafe("loyalty.summary.worth", "Worth")}
            value={fp(summary.value)}
            hint={tSafe("loyalty.summary.valuePerPoint", "{value} a point", { value: fp(summary.rules.valuePerPoint) })}
          />
          <StatStripCell
            label={tSafe("loyalty.summary.tier", "Tier")}
            value={summary.tier?.name ?? tSafe("loyalty.summary.noTier", "None")}
            hint={
              summary.nextTier
                ? tSafe("loyalty.summary.nextTier", "{points} points to {tier}", {
                    points: pts(summary.nextTier.pointsToGo),
                    tier: summary.nextTier.tier.name,
                  })
                : summary.tier
                  ? tSafe("loyalty.summary.topTier", "The top tier")
                  : undefined
            }
          />
          <StatStripCell
            label={tSafe("loyalty.summary.lifetime", "Lifetime points")}
            value={
              <>
                {pts(summary.lifetime)}
                {ptsSuffix}
              </>
            }
            hint={tSafe("loyalty.summary.lifetimeHint", "Earned and kept; tiers count these")}
          />
        </StatStrip>
      )}

      <Card className="min-w-0">
        <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
          <CardTitle className="text-base">{tSafe("loyalty.historyTitle", "Points history")}</CardTitle>
          {canAdjust && !customer.isActive ? (
            // G13: an archived customer's points are not adjusted (the server refuses too).
            <p className="text-xs text-muted-foreground" data-testid="adjust-points-archived">
              {tSafe("loyalty.adjust.archived", "Archived: restore the customer to adjust their points.")}
            </p>
          ) : canAdjust ? (
            <Button type="button" size="sm" disabled={!summary} onClick={openAdjust} data-testid="adjust-points">
              <SlidersHorizontal className="h-4 w-4" />
              {tSafe("loyalty.adjust.action", "Adjust points")}
            </Button>
          ) : null}
        </CardHeader>
        <CardContent className="overflow-x-auto p-0 sm:px-6 sm:pb-6">
          {!summary ? (
            <div className="px-6 pb-6 sm:px-0 sm:pb-0">
              <Skeleton className="h-24 w-full" />
            </div>
          ) : rows.length === 0 ? (
            <EmptyState kind="empty" size="sm" icon={<Star />} title={tSafe("loyalty.empty", "No points yet.")} />
          ) : (
            // The card has no side padding on a phone: the frame keeps the inset the rest of the card has.
            <TableFrame bare className="mx-6 sm:mx-0">
              <TableHeader>
                <TableRow>
                  <TableHead>{tSafe("loyalty.columns.date", "Date")}</TableHead>
                  <TableHead>{tSafe("loyalty.columns.kind", "Kind")}</TableHead>
                  <TableHead className="text-end">{tSafe("loyalty.columns.points", "Points")}</TableHead>
                  <TableHead className="text-end">{tSafe("loyalty.columns.balance", "Balance")}</TableHead>
                  <TableHead>{tSafe("loyalty.columns.reference", "Sale / return")}</TableHead>
                  <TableHead>{tSafe("loyalty.columns.by", "By")}</TableHead>
                  <TableHead>{tSafe("loyalty.columns.reason", "Reason")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="whitespace-nowrap text-sm">{when(row.at)}</TableCell>
                    <TableCell className="whitespace-nowrap">{kindLabel(row)}</TableCell>
                    <TableCell
                      className={cn(
                        "whitespace-nowrap text-end font-medium tabular-nums",
                        row.points > 0 ? "text-status-success-ink" : "text-status-danger-ink",
                      )}
                    >
                      {row.points > 0 ? "+" : row.points < 0 ? "−" : ""}
                      {pts(Math.abs(row.points))}
                    </TableCell>
                    {/* G14: the balance once the row was written; "—" on rows from before it was kept. */}
                    <TableCell className="whitespace-nowrap text-end tabular-nums text-muted-foreground">
                      {row.balanceAfter === null ? "—" : pts(row.balanceAfter)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{reference(row)}</TableCell>
                    <TableCell className="whitespace-nowrap text-sm">{row.byName || "—"}</TableCell>
                    <TableCell className="min-w-[160px] text-sm text-muted-foreground">{row.reason || "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </TableFrame>
          )}
          {next ? (
            <div className="flex justify-center px-6 py-3 sm:px-0 sm:pb-0">
              <Button type="button" variant="secondary" size="sm" disabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {tSafe("loyalty.loadMore", "Load more")}
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Dialog open={adjustOpen} onOpenChange={(open) => (open ? null : setAdjustOpen(false))}>
        <DialogContent className="grid-cols-1">
          <DialogHeader>
            <DialogTitle>{tSafe("loyalty.adjust.title", "Adjust points")}</DialogTitle>
            <DialogDescription>
              {tSafe("loyalty.adjust.hint", "For points given by mistake or as a goodwill gesture. Points from sales are earned and spent on their own.")}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-2">
            <RadioGroup value={direction} onValueChange={(value) => setDirection(value as Direction)} className="grid-cols-2">
              <Label htmlFor="loyalty-adjust-add" className="flex cursor-pointer items-center gap-2 rounded-md border p-3 font-normal">
                <RadioGroupItem id="loyalty-adjust-add" value="add" />
                {tSafe("loyalty.adjust.add", "Add points")}
              </Label>
              <Label htmlFor="loyalty-adjust-remove" className="flex cursor-pointer items-center gap-2 rounded-md border p-3 font-normal">
                <RadioGroupItem id="loyalty-adjust-remove" value="remove" disabled={available <= 0} />
                {tSafe("loyalty.adjust.remove", "Take points off")}
              </Label>
            </RadioGroup>
            <div className="grid gap-1.5">
              <Label htmlFor="loyalty-adjust-points" required>{tSafe("loyalty.adjust.points", "Points")}</Label>
              <NumberInput
                id="loyalty-adjust-points"
                inputMode="numeric"
                min={1}
                max={direction === "remove" ? Math.max(1, available) : undefined}
                normalize={Math.trunc}
                value={points}
                onValueChange={setPoints}
              />
              <p className="text-xs text-muted-foreground">
                {direction === "remove"
                  ? tSafe("loyalty.adjust.available", "The customer holds {points} points.", { points: pts(available) })
                  : summary && points
                    ? tSafe("loyalty.adjust.worth", "Worth {value}.", { value: fp(points * summary.rules.valuePerPoint) })
                    : tSafe("loyalty.adjust.wholePoints", "Whole points only.")}
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="loyalty-adjust-reason" required>{tSafe("loyalty.adjust.reason", "Reason")}</Label>
              <Textarea id="loyalty-adjust-reason" rows={2} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setAdjustOpen(false)} disabled={saving}>
              {tSafe("common.cancel", "Cancel")}
            </Button>
            <Button type="button" disabled={saving || !pointsValid || !reason.trim()} onClick={() => void submitAdjust()}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {direction === "add" ? tSafe("loyalty.adjust.add", "Add points") : tSafe("loyalty.adjust.remove", "Take points off")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

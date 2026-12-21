"use client";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { EmptyState } from "@/components/common/empty-state";
import { PageShell } from "@/components/common/page-shell";
import { RecordHeader } from "@/components/common/record-header";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { StatusMark } from "@/components/patterns/status-mark";
import { StatusTimeline, type StatusTimelineEntry } from "@/components/patterns/status-timeline";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { ApiClientError, describeApiError } from "@/lib/api/client";
import { tillLinkFor } from "@/lib/pos/till-handoff-link";
import { cancelHolding, extendHolding, getHolding, pauseHolding, resumeHolding, type HoldingDetail } from "@/lib/memberships/memberships-client";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { formatDay, leftPercent, num, relativeDay } from "./memberships-format";
import { HOLDING_STATES, HOLDING_STATE_WORDS } from "./states";

type Load = { state: "loading" } | { state: "error"; message: string; status?: number } | { state: "ready"; data: HoldingDetail };
type Action = "extend" | "cancel" | "pause" | null;

/**
 * SV26 A customer's plan (`/customers/memberships/held/[id]`), archetype A2 with no Primary (uses happen at the till and when
 * booking). The header names the customer and the plan with its status; the strip says what is left (a package: left, used, ends,
 * value left; a membership: ends, saved so far, points earned, visits this period). Tabs: Uses (every use and give-back, linked
 * to its sale) and History (K14). Extend takes a new end date or more months and a reason; Pause and Resume are for memberships;
 * "Cancel and refund" sends the person to the plan's sale to return its line (the return refunds what is unused), "Cancel without
 * refund" forfeits what is left. Needs `memberships.view`; changes `memberships.manage` (`canManage`).
 */
export function HoldingDetailView({ id, canManage }: { id: string; canManage: boolean }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const locale = useLocale();
  const router = useRouter();
  const params = useSearchParams();
  const fp = useCurrencyFormatter();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [action, setAction] = useState<Action>(null);
  const [busy, setBusy] = useState(false);
  const [endsOn, setEndsOn] = useState("");
  const [months, setMonths] = useState(1);
  const [reason, setReason] = useState("");
  // Gym & Club fixes (C14): the pause dialog's last paused day (empty: until resumed by hand).
  const [pauseUntil, setPauseUntil] = useState("");
  const [tab, setTab] = useState("uses");

  const reload = useCallback(() => {
    setLoad({ state: "loading" });
    getHolding(id)
      .then((data) => setLoad({ state: "ready", data }))
      .catch((error) => setLoad({ state: "error", message: describeApiError(error, tSafe("cg3Memberships.loadFailed", "Could not load this")), status: error instanceof ApiClientError ? error.status : undefined }));
  }, [id, tSafe]);

  useEffect(reload, [reload]);

  // The ⋯ menu of the Holders table sends `?action=extend|pause|resume|cancel`.
  const requested = params.get("action");
  useEffect(() => {
    if (load.state !== "ready" || !canManage || !requested) return;
    if (requested === "extend" || requested === "cancel" || requested === "pause") setAction(requested);
    if (requested === "resume") void run(() => resumeHolding(id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load.state, requested]);

  async function run(work: () => Promise<HoldingDetail>) {
    setBusy(true);
    try {
      const data = await work();
      setLoad({ state: "ready", data });
      setAction(null);
      setReason("");
      setPauseUntil("");
      router.replace(`/customers/memberships/held/${id}`);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("cg3Memberships.detail.changeFailed", "That was not changed")));
    } finally {
      setBusy(false);
    }
  }

  if (load.state === "loading") {
    return (
      <PageShell width="record" aria-busy="true" data-testid="holding-loading">
        <Skeleton className="h-14 w-80" />
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-48 w-full" />
      </PageShell>
    );
  }
  if (load.state === "error") {
    return (
      <EmptyState
        kind="empty"
        icon={<CircleAlert />}
        tone={load.status === 404 ? "neutral" : "danger"}
        title={load.status === 404 ? tSafe("cg3Memberships.detail.notFound", "This plan was not found") : tSafe("cg3Memberships.errorTitle", "Could not load this")}
        description={load.status === 404 ? undefined : load.message}
        primary={load.status === 404 ? <Button asChild variant="outline"><Link href="/customers/memberships">{tSafe("cg3Memberships.title", "Memberships")}</Link></Button> : <Button variant="outline" onClick={reload}>{tSafe("cg3Memberships.retry", "Try again")}</Button>}
      />
    );
  }

  const holding = load.data;
  const isPackage = holding.kind === "package";
  const ended = holding.status === "used_up" || holding.status === "expired" || holding.status === "cancelled";
  const canExtend = canManage && holding.status !== "cancelled" && holding.status !== "used_up" && holding.endsOn !== null;
  const unused = holding.left;
  const entries: StatusTimelineEntry[] = holding.history.map((event) => ({
    id: event.id,
    at: event.at,
    atDisplay: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(event.at)),
    kind: "event",
    text: event.summary,
    ...(event.reason ? { detail: event.reason } : {}),
    ...(event.byName ? { actor: { name: event.byName } } : {}),
  }));

  return (
    <PageShell width="record" data-testid="holding-detail">
      <RecordHeader
        avatar={{ name: holding.customerName }}
        title={holding.planName}
        status={<StatusMark entry={HOLDING_STATES[holding.state]} look="pill" label={tSafe(HOLDING_STATES[holding.state].labelKey, HOLDING_STATE_WORDS[holding.state])} />}
        meta={
          <>
            <Link href={`/customers/${holding.customerId}`} className="underline-offset-4 hover:underline">
              {holding.customerName}
            </Link>
            {" · "}
            {tSafe("cg3Memberships.detail.bought", "Bought {date} at {branch}", { date: formatDay(holding.boughtAt.slice(0, 10), locale), branch: holding.locationName ?? "" })}
            {" · "}
            <Link href={`/sales/${holding.saleId}`} className="underline-offset-4 hover:underline">
              {holding.saleNumber}
            </Link>
          </>
        }
        actions={
          <>
            {/* Gym & Club fixes (B5): renew at the till: the customer and this plan go in. */}
            {holding.planId ? (
              <Button asChild variant="outline" data-testid="holding-renew">
                <Link href={tillLinkFor({ customerId: holding.customerId, planId: holding.planId })}>{tSafe("cg3Memberships.detail.renewAtTill", "Renew at till")}</Link>
              </Button>
            ) : null}
            {canExtend && !ended ? (
              <Button variant="outline" onClick={() => setAction("extend")} data-testid="holding-extend">
                {tSafe("cg3Memberships.extend", "Extend")}
              </Button>
            ) : null}
          </>
        }
        more={
          canManage && holding.status !== "cancelled" ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" aria-label={tSafe("cg3Memberships.detail.more", "More actions")}>
                  <MoreHorizontal className="size-4" aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {!isPackage && holding.status === "active" ? <DropdownMenuItem onSelect={() => setAction("pause")}>{tSafe("cg3Memberships.pause", "Pause")}</DropdownMenuItem> : null}
                {!isPackage && holding.status === "paused" ? <DropdownMenuItem onSelect={() => void run(() => resumeHolding(id))}>{tSafe("cg3Memberships.resume", "Resume")}</DropdownMenuItem> : null}
                <DropdownMenuItem className="text-status-danger-ink" onSelect={() => setAction("cancel")}>
                  {tSafe("cg3Memberships.detail.cancelAndRefund", "Cancel and refund")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : undefined
        }
      >
        <StatStrip>
          {isPackage ? (
            <>
              <StatStripCell strong label={tSafe("cg3Memberships.col.left", "Left")} value={tSafe("cg3Memberships.leftOf", "{left} of {total}", { left: holding.left, total: holding.total })} hint={`${leftPercent(holding.left, holding.total)}%`} />
              <StatStripCell label={tSafe("cg3Memberships.detail.used", "Used")} value={String(holding.used)} />
              <StatStripCell label={tSafe("cg3Memberships.col.ends", "Ends")} value={holding.endsOn ? formatDay(holding.endsOn, locale) : tSafe("cg3Memberships.never", "Never expires")} hint={holding.endsOn ? relativeDay(holding.endsOn, locale) : undefined} />
              <StatStripCell label={tSafe("cg3Memberships.detail.valueLeft", "Value left")} value={fp(num(holding.valueLeft))} />
            </>
          ) : (
            <>
              <StatStripCell strong label={tSafe("cg3Memberships.col.ends", "Ends")} value={formatDay(holding.endsOn, locale)} hint={holding.endsOn ? relativeDay(holding.endsOn, locale) : undefined} />
              <StatStripCell label={tSafe("cg3Memberships.detail.saved", "Saved so far")} value={fp(num(holding.savedTotal))} />
              <StatStripCell label={tSafe("cg3Memberships.detail.pointsEarned", "Points earned")} value={String(holding.pointsEarned)} />
              <StatStripCell label={tSafe("cg3Memberships.detail.visitsPeriod", "Visits this period")} value={String(holding.visitsThisPeriod)} />
            </>
          )}
        </StatStrip>
      </RecordHeader>

      {ended ? (
        <p className="rounded-control border border-border bg-muted px-4 py-3 text-small text-ink-2" role="status">
          {holding.status === "used_up"
            ? tSafe("cg3Memberships.detail.usedUpOn", "Used up on {date}", { date: formatDay((holding.uses[0]?.at ?? holding.boughtAt).slice(0, 10), locale) })
            : holding.status === "expired"
              ? tSafe("cg3Memberships.detail.expiredOn", "Expired on {date}", { date: formatDay(holding.endsOn, locale) })
              : tSafe("cg3Memberships.detail.cancelledNote", "Cancelled")}
        </p>
      ) : null}

      <Tabs value={tab} onValueChange={setTab}>
        <UnderlineTabsList>
          {isPackage ? <UnderlineTabsTrigger value="uses">{tSafe("cg3Memberships.detail.uses", "Uses")}</UnderlineTabsTrigger> : null}
          <UnderlineTabsTrigger value="history">{tSafe("cg3Memberships.detail.history", "History")}</UnderlineTabsTrigger>
        </UnderlineTabsList>
        {isPackage ? (
          <TabsContent value="uses" className="pt-4">
            {holding.uses.length === 0 ? (
              <EmptyState kind="empty" title={tSafe("cg3Memberships.detail.noUses", "Not used yet")} description={tSafe("cg3Memberships.detail.noUsesHelp", "A use appears here when a sale or an appointment takes it.")} size="sm" />
            ) : (
              <TableFrame tableClassName="min-w-[640px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>{tSafe("cg3Memberships.detail.date", "Date")}</TableHead>
                    <TableHead>{tSafe("cg3Memberships.detail.item", "Item")}</TableHead>
                    <TableHead>{tSafe("cg3Memberships.detail.where", "Where")}</TableHead>
                    <TableHead>{tSafe("cg3Memberships.detail.by", "By")}</TableHead>
                    <TableHead className="text-end">{tSafe("cg3Memberships.detail.leftAfter", "Left after")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {holding.uses.map((use) => (
                    <TableRow key={use.id}>
                      <TableCell className="text-small">{new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(use.at))}</TableCell>
                      <TableCell className="text-small">{use.kind === "give_back" ? tSafe("cg3Memberships.detail.givenBack", "Given back: {item}", { item: use.itemName }) : use.uses > 1 ? `${use.uses} × ${use.itemName}` : use.itemName}</TableCell>
                      <TableCell className="text-small">
                        {use.saleId ? (
                          <Link href={`/sales/${use.saleId}`} className="underline-offset-4 hover:underline">
                            {tSafe("cg3Memberships.detail.till", "Till · {number}", { number: use.saleNumber ?? "" })}
                          </Link>
                        ) : use.appointmentId ? (
                          tSafe("cg3Memberships.detail.appointment", "Appointment")
                        ) : (
                          "–"
                        )}
                      </TableCell>
                      <TableCell className="text-small text-ink-2">{use.byName ?? "–"}</TableCell>
                      <TableCell className="text-end text-small tabular-nums">{use.leftAfter}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </TableFrame>
            )}
          </TabsContent>
        ) : null}
        <TabsContent value="history" className="pt-4">
          <StatusTimeline entries={entries} title={tSafe("cg3Memberships.detail.history", "History")} />
        </TabsContent>
      </Tabs>

      <Dialog open={action === "extend"} onOpenChange={(open) => !open && setAction(null)}>
        <DialogContent className="max-w-[400px]">
          <DialogHeader>
            <DialogTitle>{tSafe("cg3Memberships.extend", "Extend")}</DialogTitle>
            <DialogDescription>{holding.endsOn ? tSafe("cg3Memberships.detail.endsNow", "It ends {date}.", { date: formatDay(holding.endsOn, locale) }) : ""}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="extend-date">{tSafe("cg3Memberships.detail.newEnd", "New end date")}</Label>
              <Input id="extend-date" type="date" value={endsOn} onChange={(event) => setEndsOn(event.target.value)} min={holding.endsOn ?? undefined} />
            </div>
            <div className="flex items-end gap-2">
              <div className="space-y-1.5">
                <Label htmlFor="extend-months">{tSafe("cg3Memberships.detail.orMonths", "Or add months")}</Label>
                <Input id="extend-months" type="number" min={1} max={120} value={months} onChange={(event) => setMonths(Math.max(1, Number(event.target.value) || 1))} className="w-24" />
              </div>
              <Button type="button" variant="outline" disabled={!holding.endsOn} onClick={() => holding.endsOn && setEndsOn(addMonthsLocal(holding.endsOn, months))}>
                {tSafe("cg3Memberships.detail.plusMonths", "+ {n} month", { n: months })}
              </Button>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="extend-reason">{tSafe("cg3Memberships.detail.reason", "Reason")}</Label>
              <Textarea id="extend-reason" value={reason} onChange={(event) => setReason(event.target.value)} rows={2} maxLength={500} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAction(null)}>
              {tSafe("cg3Memberships.detail.close", "Close")}
            </Button>
            <Button disabled={busy || !endsOn || !reason.trim()} onClick={() => void run(() => extendHolding(id, { endsOn, reason }))} data-testid="holding-extend-confirm">
              {tSafe("cg3Memberships.extend", "Extend")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Gym & Club fixes (C14): a pause is asked, not a single click: until when (optional; it resumes by itself), and why. */}
      <Dialog open={action === "pause"} onOpenChange={(open) => !open && setAction(null)}>
        <DialogContent className="max-w-[400px]">
          <DialogHeader>
            <DialogTitle>{tSafe("cg3Memberships.detail.pauseQuestion", "Pause {plan}?", { plan: holding.planName })}</DialogTitle>
            <DialogDescription>{tSafe("cg3Memberships.detail.pauseHelp", "The days it is paused are added to its end when it resumes.")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="pause-until">{tSafe("cg3Memberships.detail.pauseUntil", "Paused until (optional)")}</Label>
              <Input id="pause-until" type="date" value={pauseUntil} onChange={(event) => setPauseUntil(event.target.value)} min={new Date().toISOString().slice(0, 10)} data-testid="holding-pause-until" />
              <p className="text-caption text-ink-3">{tSafe("cg3Memberships.detail.pauseUntilHelp", "It resumes by itself the day after. Leave it empty to resume by hand.")}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pause-reason">{tSafe("cg3Memberships.detail.reasonOptional", "Reason (optional)")}</Label>
              <Textarea id="pause-reason" value={reason} onChange={(event) => setReason(event.target.value)} rows={2} maxLength={500} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAction(null)}>
              {tSafe("cg3Memberships.detail.close", "Close")}
            </Button>
            <Button disabled={busy} onClick={() => void run(() => pauseHolding(id, { until: pauseUntil || null, reason: reason.trim() || null }))} data-testid="holding-pause-confirm">
              {tSafe("cg3Memberships.pause", "Pause")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={action === "cancel"} onOpenChange={(open) => !open && setAction(null)}>
        <DialogContent className="max-w-[440px]">
          <DialogHeader>
            <DialogTitle>{isPackage && unused > 0 ? tSafe("cg3Memberships.detail.refundQuestion", "Refund {amount} for {n} unused visits?", { amount: fp(num(holding.valueLeft)), n: unused }) : tSafe("cg3Memberships.detail.cancelQuestion", "Cancel this {plan}?", { plan: holding.planName })}</DialogTitle>
            <DialogDescription>{tSafe("cg3Memberships.detail.cancelHelp", "A refund is a return of the plan's line on its sale. Cancelling without one forfeits what is left.")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="cancel-reason">{tSafe("cg3Memberships.detail.reason", "Reason")}</Label>
            <Textarea id="cancel-reason" value={reason} onChange={(event) => setReason(event.target.value)} rows={2} maxLength={500} />
          </div>
          <DialogFooter className="gap-2 sm:justify-between">
            <Button variant="outline" asChild>
              <Link href={`/sales/${holding.saleId}`}>{tSafe("cg3Memberships.detail.refundAtSale", "Refund on the sale")}</Link>
            </Button>
            <Button variant="destructive" disabled={busy || !reason.trim()} onClick={() => void run(() => cancelHolding(id, { reason }))} data-testid="holding-cancel-confirm">
              {tSafe("cg3Memberships.detail.cancelWithout", "Cancel without refund")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}

/** The same day `months` months on, clamped to the month's end (the server's own rule for a new end date). */
function addMonthsLocal(day: string, months: number): string {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(date, last));
  return target.toISOString().slice(0, 10);
}

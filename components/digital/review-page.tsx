"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { approveHeldOrder, getReviewRules, listReviewQueue, rejectHeldOrder, saveReviewRules, type HeldOrder, type HoldReason, type ReviewRules } from "./digital-client";
import { DigitalTabs, ErrorView, LoadingRows, PAGE_CLASS } from "./parts";
import { BlockedCustomersCard } from "./blocked-customers-card";
import { formatWhen, num, useLoad } from "./use-load";

/** The rule as the save sends it (pure): a blank amount is no amount rule. Null: the amount is not a number of 0 or more. */
export function reviewRulesBody(amount: string, firstOrder: boolean): { holdOver: number | null; holdFirstOrder: boolean } | null {
  const text = amount.trim();
  if (!text) return { holdOver: null, holdFirstOrder: firstOrder };
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) return null;
  return { holdOver: value, holdFirstOrder: firstOrder };
}

/** The English of each hold reason (the catalogue key `digitalReview.reason.<reason>`). */
export const REASON_WORDS: Record<HoldReason, string> = { amount: "Over the amount", first_order: "First order", daily_limit: "Over the daily limit (offline sale)", blocked: "Blocked customer (offline sale)" };

/** "3 × Steam card 50 USD, 1 × Netflix 1 month": an order's units by product (pure). */
export function itemsLine(items: HeldOrder["items"]): string {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item.productName, (counts.get(item.productName) ?? 0) + 1);
  return [...counts.entries()].map(([name, n]) => `${n} × ${name}`).join(", ");
}

/**
 * BT T2 Digital Goods (D-772): Products → Digital goods → Review. A digital goods shop's rule (`digital.review`, type-only,
 * changed with `digital.manage`): hold a sale whose digital items come to more than an amount, or a customer's first order.
 * The queue (`digital.approve`): each held sale with why it waits, Approve (its codes, links and credits are then sent as
 * usual) or Reject with a reason (nothing is sent, the codes go back to the pool, the refund is made with a return); and the
 * last 30 days' decisions. Until approved, nothing of a held sale is printed, sent or opens from its link.
 *
 * BT T3 Digital Goods (D-773): an offline sale that came back over a daily limit or for a blocked customer waits here too, and
 * "Blocked customers" (`digital.approve`, a digital goods shop's) blocks a customer from digital items and allows them again.
 */
export function ReviewPage({ canManage, canApprove, ruleOn }: { canManage: boolean; canApprove: boolean; ruleOn: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const fp = useCurrencyFormatter();
  const [queue, reloadQueue] = useLoad(() => (canApprove ? listReviewQueue() : Promise.resolve({ held: [], decided: [] })), [canApprove], tSafe("cg3Dg.errorTitle", "Could not load this"));
  const [rules, setRules] = useState<ReviewRules | null>(null);
  const [amount, setAmount] = useState("");
  const [firstOrder, setFirstOrder] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<HeldOrder | null>(null);
  const [note, setNote] = useState("");

  useEffect(() => {
    if (!ruleOn || !canManage) return;
    getReviewRules()
      .then((loaded) => {
        setRules(loaded);
        setAmount(loaded.holdOver === null ? "" : String(num(loaded.holdOver)));
        setFirstOrder(loaded.holdFirstOrder);
      })
      .catch((error) => toast.error(describeApiError(error, tSafe("cg3Dg.errorTitle", "Could not load this"))));
  }, [ruleOn, canManage, tSafe]);

  async function saveRule() {
    const body = reviewRulesBody(amount, firstOrder);
    if (!body) return toast.error(tSafe("digitalReview.amountInvalid", "Enter an amount of 0 or more, or leave it blank"));
    setSaving(true);
    try {
      setRules(await saveReviewRules(body));
      toast.success(tSafe("digitalReview.ruleSaved", "Review rule saved"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("digitalReview.ruleFailed", "The review rule was not saved")));
    } finally {
      setSaving(false);
    }
  }

  async function approve(order: HeldOrder) {
    setBusy(order.saleId);
    try {
      const done = await approveHeldOrder(order.saleId, null);
      toast.success(tSafe("digitalReview.approved", "{sale} approved: {n, plural, one {# item} other {# items}} on the way", { sale: order.saleNumber, n: done.approved }));
      reloadQueue();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("digitalReview.approveFailed", "The order was not approved")));
    } finally {
      setBusy(null);
    }
  }

  async function reject() {
    if (!rejecting || !note.trim()) return;
    setBusy(rejecting.saleId);
    try {
      await rejectHeldOrder(rejecting.saleId, note.trim());
      toast.success(tSafe("digitalReview.rejected", "{sale} rejected. Refund it with a return.", { sale: rejecting.saleNumber }));
      setRejecting(null);
      setNote("");
      reloadQueue();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("digitalReview.rejectFailed", "The order was not rejected")));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className={PAGE_CLASS} data-testid="digital-review-page">
      <PageHeader title={tSafe("cg3Dg.title", "Digital goods")} description={tSafe("cg3Dg.description", "Codes, downloads and top-ups delivered after a sale.")} />
      <DigitalTabs active="review" />

      {ruleOn && canManage ? (
        <Card data-testid="review-rule-card">
          <CardHeader>
            <CardTitle>{tSafe("digitalReview.ruleTitle", "Check orders before sending")}</CardTitle>
            <CardDescription>{tSafe("digitalReview.ruleHelp", "A sale this rule catches keeps its codes, links and credits back until someone approves it. Nothing is printed on the receipt or sent before then.")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-2 sm:max-w-xs">
              <Label htmlFor="review-hold-over">{tSafe("digitalReview.holdOver", "Hold when digital items come to more than")}</Label>
              <Input id="review-hold-over" inputMode="decimal" value={amount} placeholder={tSafe("digitalReview.noLimit", "No limit")} onChange={(event) => setAmount(event.target.value)} />
            </div>
            <div className="flex items-center justify-between gap-4 sm:max-w-md">
              <Label htmlFor="review-first-order">{tSafe("digitalReview.firstOrder", "Hold a customer's first order")}</Label>
              <Switch id="review-first-order" checked={firstOrder} onCheckedChange={setFirstOrder} />
            </div>
            <p className="text-muted-foreground text-sm">{tSafe("digitalReview.walkIn", "A walk-in sale (no customer) is held only by the amount.")}</p>
            <div className="flex items-center gap-3">
              <Button onClick={() => void saveRule()} disabled={saving} data-testid="review-rule-save">
                {tSafe("digitalReview.saveRule", "Save rule")}
              </Button>
              {rules?.updatedAt ? <span className="text-muted-foreground text-xs">{tSafe("digitalReview.savedAt", "Saved {when}", { when: formatWhen(rules.updatedAt, locale) })}</span> : null}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {!canApprove ? (
        <EmptyState kind="forbidden" title={tSafe("digitalReview.noApprove", "Only people who approve digital orders see the queue")} description={tSafe("cg3Dg.noAccessHelp", "Ask an owner or administrator for the {permission} permission.", { permission: "digital.approve" })} />
      ) : queue.state === "loading" ? (
        <LoadingRows rows={3} />
      ) : queue.state === "error" ? (
        <ErrorView message={queue.message} onRetry={reloadQueue} />
      ) : (
        <>
          <Card data-testid="review-queue">
            <CardHeader>
              <CardTitle>{tSafe("digitalReview.waiting", "Waiting for review")}</CardTitle>
            </CardHeader>
            <CardContent>
              {queue.data.held.length === 0 ? (
                <EmptyState kind="empty" icon={<ShieldCheck />} title={tSafe("digitalReview.empty", "No order waits for review")} />
              ) : (
                <ul className="divide-y">
                  {queue.data.held.map((order) => (
                    <li key={order.saleId} className="flex flex-wrap items-center justify-between gap-3 py-3" data-testid="held-order">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{order.saleNumber}</span>
                          <span className="tabular-nums">{fp(num(order.saleTotal))}</span>
                          {order.reasons.map((reason) => (
                            <Badge key={reason} variant="outline">
                              {tSafe(`digitalReview.reason.${reason}`, REASON_WORDS[reason])}
                            </Badge>
                          ))}
                        </div>
                        <p className="text-muted-foreground text-sm">
                          {itemsLine(order.items)} · {order.customerName ?? tSafe("digitalReview.walkInCustomer", "Walk-in")} · {formatWhen(order.soldAt, locale)}
                        </p>
                      </div>
                      <div className="flex gap-2">
                        <Button variant="outline" disabled={busy === order.saleId} onClick={() => setRejecting(order)}>
                          {tSafe("digitalReview.reject", "Reject")}
                        </Button>
                        <Button disabled={busy === order.saleId} onClick={() => void approve(order)}>
                          {tSafe("digitalReview.approve", "Approve")}
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          {queue.data.decided.length > 0 ? (
            <Card>
              <CardHeader>
                <CardTitle>{tSafe("digitalReview.decided", "Decided in the last 30 days")}</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="divide-y text-sm">
                  {queue.data.decided.map((entry) => (
                    <li key={entry.saleId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <span>
                        <span className="font-medium">{entry.saleNumber}</span> · {entry.decision === "approved" ? tSafe("digitalReview.wasApproved", "Approved") : tSafe("digitalReview.wasRejected", "Rejected")}
                        {entry.note ? ` · ${entry.note}` : ""}
                      </span>
                      <span className="text-muted-foreground">{formatWhen(entry.reviewedAt, locale)}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ) : null}
        </>
      )}

      {ruleOn && canApprove ? <BlockedCustomersCard /> : null}

      <Dialog open={rejecting !== null} onOpenChange={(open) => (open ? null : setRejecting(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tSafe("digitalReview.rejectTitle", "Reject {sale}?", { sale: rejecting?.saleNumber ?? "" })}</DialogTitle>
            <DialogDescription>{tSafe("digitalReview.rejectHelp", "Nothing is sent and its codes go back to the pool. Refund the customer with a return.")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="review-reject-note">{tSafe("digitalReview.rejectNote", "Why")}</Label>
            <Textarea id="review-reject-note" value={note} maxLength={300} onChange={(event) => setNote(event.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejecting(null)}>
              {tSafe("cg3Dg.cancel", "Cancel")}
            </Button>
            <Button variant="destructive" disabled={!note.trim() || busy !== null} onClick={() => void reject()} data-testid="review-reject-confirm">
              {tSafe("digitalReview.reject", "Reject")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

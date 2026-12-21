"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Minus } from "@/components/icons/i/minus";
import { Plus } from "@/components/icons/i/plus";
import { Wallet } from "@/components/icons/i/wallet";
import { StatStrip, StatStripCell, StatStripSkeleton } from "@/components/common/stat-strip";
import { EmptyState } from "@/components/common/empty-state";
import { TableFrame } from "@/components/common/table-frame";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CurrencyNumberInput } from "@/components/ui/currency-input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useCurrency } from "@/providers/currency-provider";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { StoreCreditRow } from "@/lib/store-credit/store-credit";
import { cn } from "@/lib/utils";
import type { CustomerTabContext } from "../customer-tabs";

interface Summary {
  currency: string;
  balance: number;
  held: number;
  nextExpiry: { amount: number; expiresAt: string } | null;
}

type Action = "issue" | "deduct";

/**
 * A customer's store credit (main-app's R8 tab, on the Customer): what they
 * hold, what is on hold at a till, what expires next, and every change.
 * Someone holding `customers.manage_credit` gives credit by hand (goodwill)
 * or takes it off (given by mistake), always with a reason. Refunds to credit
 * come from the till's returns, never from here.
 */
export function CustomerStoreCreditTab({ customer, permissions, refresh }: CustomerTabContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { formatPrice, currency } = useCurrency();
  const canManage = hasPermission(permissions, "customers.manage_credit");

  const [summary, setSummary] = useState<Summary | null>(null);
  const [history, setHistory] = useState<StoreCreditRow[]>([]);
  const [action, setAction] = useState<Action | null>(null);
  const [amount, setAmount] = useState<number | undefined>(undefined);
  const [expiresOn, setExpiresOn] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [requestKey, setRequestKey] = useState("");

  const load = useCallback(async () => {
    try {
      const data = await apiClient.get<{ summary: Summary; history: StoreCreditRow[] }>(`/api/store-credit/${customer.id}`);
      setSummary(data.summary);
      setHistory(data.history);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("customers.credit.loadFailed", "Store credit could not be loaded")));
    }
  }, [customer.id, tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const open = (next: Action) => {
    setAction(next);
    setAmount(undefined);
    setExpiresOn("");
    setNote("");
    // One key per dialog: a double click or a retry gives the credit once.
    setRequestKey(`credit-${crypto.randomUUID()}`);
  };

  const submit = async () => {
    if (!action || !amount || amount <= 0 || !note.trim()) return;
    setSaving(true);
    try {
      const expiresAt = action === "issue" && expiresOn ? new Date(`${expiresOn}T23:59:59`).toISOString() : undefined;
      await apiClient.post(
        `/api/store-credit/${customer.id}`,
        { action, amount, note: note.trim(), ...(expiresAt ? { expiresAt } : {}) },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(
        action === "issue"
          ? tSafe("customers.credit.given", "Store credit given")
          : tSafe("customers.credit.takenOff", "Store credit taken off"),
      );
      setAction(null);
      await Promise.all([load(), refresh()]);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("customers.credit.saveFailed", "The store credit was not changed")));
    } finally {
      setSaving(false);
    }
  };

  const dateTime = (iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
  const date = (iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(iso));

  const describe = (row: StoreCreditRow): string => {
    if (row.type === "expire") return tSafe("customers.credit.kind.expired", "Expired");
    if (row.type === "redeem") {
      if (row.source === "adjustment") return tSafe("customers.credit.kind.adjustment", "Taken off by hand");
      if (row.status === "held") return tSafe("customers.credit.kind.held", "On hold at a POS");
      return tSafe("customers.credit.kind.spent", "Spent on a sale");
    }
    switch (row.source) {
      case "return_refund":
        return tSafe("customers.credit.kind.returnRefund", "Return refunded as credit");
      case "sale_reversal":
        return tSafe("customers.credit.kind.saleReversal", "Credit given back from a sale");
      case "opening_balance":
        return tSafe("customers.credit.kind.openingBalance", "Opening balance");
      case "gift_card_transfer":
        return tSafe("customers.credit.kind.giftCardTransfer", "From a voided gift card");
      case "exchange_credit":
        return tSafe("customers.credit.kind.exchangeCredit", "From an exchange not spent");
      default:
        return tSafe("customers.credit.kind.goodwill", "Given by the business");
    }
  };

  return (
    <div className="space-y-4">
      {/* One strip, as the Purchases, Statement and Loyalty tabs' figures (components/common/stat-strip.tsx). */}
      {!summary ? (
        <StatStripSkeleton items={3} />
      ) : (
        <StatStrip>
          <StatStripCell label={tSafe("customers.credit.balance", "Balance")} value={formatPrice(summary.balance)} />
          <StatStripCell label={tSafe("customers.credit.onHold", "On hold at a POS")} value={formatPrice(summary.held)} />
          <StatStripCell
            label={tSafe("customers.credit.nextExpiry", "Expires next")}
            value={summary.nextExpiry ? formatPrice(summary.nextExpiry.amount) : "—"}
            hint={summary.nextExpiry ? date(summary.nextExpiry.expiresAt) : undefined}
          />
        </StatStrip>
      )}

      <Card className="min-w-0">
        <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
          <CardTitle>{tSafe("customers.credit.historyTitle", "Credit history")}</CardTitle>
          {canManage ? (
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="secondary" disabled={!summary || summary.balance <= 0} onClick={() => open("deduct")}>
                <Minus className="h-4 w-4" />
                {tSafe("customers.credit.takeOff", "Take off")}
              </Button>
              <Button type="button" size="sm" disabled={!customer.isActive} onClick={() => open("issue")} data-testid="give-credit">
                <Plus className="h-4 w-4" />
                {tSafe("customers.credit.give", "Give credit")}
              </Button>
            </div>
          ) : null}
        </CardHeader>
        <CardContent className="overflow-x-auto p-0 sm:px-6 sm:pb-6">
          {!summary ? (
            <div className="px-6 pb-6 sm:px-0 sm:pb-0">
              <Skeleton className="h-24 w-full" />
            </div>
          ) : history.length === 0 ? (
            <EmptyState kind="empty" size="sm" icon={<Wallet />} title={tSafe("customers.credit.empty", "No store credit yet.")} />
          ) : (
            // The card has no side padding on a phone: the frame keeps the inset the rest of the card has (as the Loyalty tab).
            <TableFrame bare className="mx-6 sm:mx-0">
              <TableHeader>
                <TableRow>
                  <TableHead>{tSafe("customers.credit.columns.date", "Date")}</TableHead>
                  <TableHead>{tSafe("customers.credit.columns.kind", "Kind")}</TableHead>
                  <TableHead className="text-end">{tSafe("customers.credit.amount", "Amount")}</TableHead>
                  <TableHead>{tSafe("customers.credit.expires", "Expires")}</TableHead>
                  <TableHead>{tSafe("customers.credit.columns.by", "By")}</TableHead>
                  <TableHead>{tSafe("customers.credit.reason", "Reason")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {history.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="whitespace-nowrap text-sm">{dateTime(row.createdAt)}</TableCell>
                    <TableCell className="whitespace-nowrap">{describe(row)}</TableCell>
                    <TableCell
                      className={cn(
                        "whitespace-nowrap text-end font-medium tabular-nums",
                        row.type === "issue" ? "text-status-success-ink" : "text-status-danger-ink",
                      )}
                    >
                      {row.type === "issue" ? "+" : "−"}
                      {formatPrice(row.amount)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                      {row.type === "issue" && row.expiresAt
                        ? tSafe("customers.credit.lotExpires", "Expires {date}, {left} left", {
                            date: date(row.expiresAt),
                            left: formatPrice(row.remaining ?? 0),
                          })
                        : "—"}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-sm">{row.createdByName || "—"}</TableCell>
                    <TableCell className="min-w-[160px] text-sm text-muted-foreground">{row.note || "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </TableFrame>
          )}
        </CardContent>
      </Card>

      <Dialog open={action !== null} onOpenChange={(next) => (next ? null : setAction(null))}>
        <DialogContent className="grid-cols-1">
          <DialogHeader>
            <DialogTitle>
              {action === "deduct"
                ? tSafe("customers.credit.takeOffTitle", "Take store credit off")
                : tSafe("customers.credit.giveTitle", "Give store credit")}
            </DialogTitle>
            <DialogDescription>
              {action === "deduct"
                ? tSafe("customers.credit.takeOffHint", "For credit given by mistake. The soonest-expiring credit is taken first.")
                : tSafe("customers.credit.giveHint", "Credit the customer can spend at the POS. Refunds to credit come from returns, not from here.")}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-2">
            <div className="grid gap-1.5">
              <Label htmlFor="credit-amount" required>{tSafe("customers.credit.amount", "Amount")}</Label>
              <CurrencyNumberInput id="credit-amount" currencySymbol={currency.symbol} value={amount} min={0} onValueChange={setAmount} />
            </div>
            {action === "issue" ? (
              <div className="grid gap-1.5">
                <Label htmlFor="credit-expires">
                  {tSafe("customers.credit.expires", "Expires")}{" "}
                  <span className="text-muted-foreground">{tSafe("customers.credit.optional", "(optional)")}</span>
                </Label>
                <Input id="credit-expires" type="date" value={expiresOn} onChange={(event) => setExpiresOn(event.target.value)} />
              </div>
            ) : null}
            <div className="grid gap-1.5">
              <Label htmlFor="credit-note" required>{tSafe("customers.credit.reason", "Reason")}</Label>
              <Textarea id="credit-note" rows={2} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setAction(null)}>
              {tSafe("common.cancel", "Cancel")}
            </Button>
            <Button type="button" disabled={saving || !amount || amount <= 0 || !note.trim()} onClick={() => void submit()}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {action === "deduct" ? tSafe("customers.credit.takeOff", "Take off") : tSafe("customers.credit.give", "Give credit")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

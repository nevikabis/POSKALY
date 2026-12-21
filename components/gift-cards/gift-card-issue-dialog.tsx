"use client";

import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Copy } from "@/components/icons/i/copy";
import { Gift } from "@/components/icons/i/gift";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Search } from "@/components/icons/i/search";
import { UserCheck } from "@/components/icons/i/user-check";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { CurrencyNumberInput } from "@/components/ui/currency-input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError, refusalMessage } from "@/lib/api/client";
import { GIFT_CARD_ISSUE_PURPOSES, GIFT_CARD_NOTE_MAX, type GiftCardIssuePurpose } from "@/lib/gift-cards/gift-card-issue";
import { giftCardAmountProblem, maskGiftCardCode } from "@/lib/gift-cards/gift-card-rules";
import { useCurrency, useCurrencyFormatter } from "@/providers/currency-provider";

/** What the dialog needs of Settings → Gift cards. */
export interface GiftCardIssueSettings {
  currency: string;
  minValue: number;
  maxValue: number;
  defaultExpiryDays: number;
  pinRequired: boolean;
  /** Cards are taken as payment: a card issued with this off could not be spent. */
  acceptRedemption: boolean;
}

interface CustomerHit {
  _id: string;
  name: string;
  phone?: string | null;
  email?: string | null;
}

interface IssueAnswer {
  card: { id: string; number: string; last4: string; balance: number; expiresAt: string | null };
  giftCardSecret?: { number: string; code: string; pin: string | null; amount: number; expiresAt: string | null };
  giftCardCodeWithheld?: { number: string; last4: string };
  emailed: boolean;
}

/** Today plus `days`, as the date field reads it (the browser's day; the server files it in the business's). */
function dayAfter(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/**
 * "Issue gift card" (R6, `gift_cards.issue`): a card given with nothing paid —
 * a promotion, compensation, another reason — for an amount within the
 * settings, to a customer or nobody, its code emailed when an address is
 * given. The answer's code and PIN are shown here once, as the till shows a
 * sold card's; closing the dialog drops them (a manager can show the code
 * again and set a new PIN). One Idempotency-Key per dialog: a double click or
 * a retry issues one card.
 */
export function GiftCardIssueDialog({ open, onOpenChange, settings }: { open: boolean; onOpenChange: (open: boolean) => void; settings: GiftCardIssueSettings }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const router = useRouter();
  const { currency } = useCurrency();
  const fp = useCurrencyFormatter(settings.currency);

  const [amount, setAmount] = useState<number | undefined>(undefined);
  const [purpose, setPurpose] = useState<GiftCardIssuePurpose>("promotion");
  const [customer, setCustomer] = useState<CustomerHit | null>(null);
  const [customerSearch, setCustomerSearch] = useState("");
  const [customerHits, setCustomerHits] = useState<CustomerHit[]>([]);
  const [recipientEmail, setRecipientEmail] = useState("");
  const [note, setNote] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [requestKey, setRequestKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [issued, setIssued] = useState<IssueAnswer | null>(null);

  useEffect(() => {
    if (!open) return;
    setAmount(undefined);
    setPurpose("promotion");
    setCustomer(null);
    setCustomerSearch("");
    setCustomerHits([]);
    setRecipientEmail("");
    setNote("");
    setExpiresOn(settings.defaultExpiryDays > 0 ? dayAfter(settings.defaultExpiryDays) : "");
    setRequestKey(`gift-card-issue-${crypto.randomUUID()}`);
    setIssued(null);
  }, [open, settings.defaultExpiryDays]);

  useEffect(() => {
    const term = customerSearch.trim();
    if (term.length < 2) {
      setCustomerHits([]);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      apiClient
        .get<{ customers: CustomerHit[] }>("/api/customers/search", { query: { q: term, limit: 8 } })
        .then((data) => live && setCustomerHits(data.customers))
        .catch(() => live && setCustomerHits([]));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [customerSearch]);

  const amountProblem = amount === undefined ? null : giftCardAmountProblem(amount, settings, settings.currency);
  const emailValid = !recipientEmail.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail.trim());
  const canSubmit = settings.acceptRedemption && amount !== undefined && amount > 0 && !amountProblem && emailValid && !saving;

  const close = (next: boolean) => {
    if (next || saving) return;
    if (issued) router.refresh();
    onOpenChange(false);
  };

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    try {
      const answer = await apiClient.post<IssueAnswer>(
        "/api/gift-cards/issue",
        {
          amount,
          purpose,
          customerId: customer?._id ?? null,
          recipientEmail: recipientEmail.trim() || null,
          note: note.trim() || null,
          expiresOn: expiresOn || null,
        },
        { headers: { "Idempotency-Key": requestKey } },
      );
      setIssued(answer);
    } catch (error) {
      toast.error(refusalMessage(error) ?? describeApiError(error, tSafe("giftCards.issue.failed", "The gift card was not issued")));
    } finally {
      setSaving(false);
    }
  };

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      toast.success(tSafe("giftCards.reveal.copied", "Code copied"));
    } catch {
      toast.error(tSafe("giftCards.reveal.copyFailed", "The code could not be copied"));
    }
  };

  const purposeLabel = (value: GiftCardIssuePurpose) =>
    value === "promotion"
      ? tSafe("giftCards.purpose.promotion", "Promotion")
      : value === "compensation"
        ? tSafe("giftCards.purpose.compensation", "Compensation")
        : tSafe("giftCards.purpose.other", "Other");

  const secret = issued?.giftCardSecret;
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="grid-cols-1 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{issued ? tSafe("giftCards.issue.doneTitle", "Gift card {number} issued", { number: issued.card.number }) : tSafe("giftCards.issue.title", "Issue a gift card")}</DialogTitle>
          <DialogDescription>
            {issued
              ? tSafe("giftCards.issue.shownOnce", "The code is shown only now. Give it to the holder: whoever has it can spend the card.")
              : tSafe("giftCards.issue.hint", "A card given with nothing paid for it. Its value is booked as an expense (Gift cards given away).")}
          </DialogDescription>
        </DialogHeader>

        {issued ? (
          <div className="grid gap-3 py-2">
            {secret ? (
              <div className="rounded-xl border border-primary/20 bg-primary/5 px-3 py-3">
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="flex items-center gap-1.5">
                    <Gift className="h-3.5 w-3.5 text-action-ink" />
                    {secret.number} · {fp(secret.amount)}
                  </span>
                  <span>
                    {secret.expiresAt
                      ? tSafe("giftCards.receipt.validUntilDate", "Valid until {date}", { date: format.dateTime(new Date(secret.expiresAt), { dateStyle: "medium" }) })
                      : tSafe("giftCards.never", "Never")}
                  </span>
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <code className="min-w-0 flex-1 break-all font-mono text-lg font-semibold tracking-wider" data-testid="gift-card-issued-code">
                    {secret.code}
                  </code>
                  <Button type="button" variant="secondary" size="sm" onClick={() => void copyCode(secret.code)}>
                    <Copy className="h-4 w-4" />
                    {tSafe("giftCards.reveal.copy", "Copy")}
                  </Button>
                </div>
                {secret.pin ? <p className="mt-1 text-sm">{tSafe("giftCards.receipt.pinIs", "PIN {pin}", { pin: secret.pin })}</p> : null}
              </div>
            ) : issued.giftCardCodeWithheld ? (
              <p role="status" className="rounded-xl border border-status-warning/40 bg-status-warning/10 px-3 py-2.5 text-sm text-status-warning-ink">
                {tSafe(
                  "giftCards.issue.codeWithheld",
                  "Gift card {card} was issued, but its code can no longer be shown here. Open the card and use {showCode}.",
                  { card: `${issued.giftCardCodeWithheld.number} ${maskGiftCardCode(issued.giftCardCodeWithheld.last4)}`, showCode: tSafe("giftCards.reveal.action", "Show code") },
                )}
              </p>
            ) : null}
            {issued.emailed ? (
              <p className="text-sm text-muted-foreground">{tSafe("giftCards.issue.emailed", "The code was emailed to {email}.", { email: recipientEmail.trim() })}</p>
            ) : recipientEmail.trim() ? (
              <p className="text-sm text-status-warning-ink">{tSafe("giftCards.issue.notEmailed", "The email was not sent (is email set up in Settings → Notifications?). Give the code another way.")}</p>
            ) : null}
          </div>
        ) : (
          <div className="grid gap-4 py-2">
            {!settings.acceptRedemption ? (
              <p role="alert" className="rounded-xl border border-status-warning/40 bg-status-warning/10 px-3 py-2.5 text-sm text-status-warning-ink">
                {tSafe("giftCards.issue.notAccepted", "Gift cards are not taken as payment (Settings → Gift cards), so a card issued now could not be spent.")}
              </p>
            ) : null}
            <div className="grid gap-1.5">
              <Label htmlFor="gift-card-issue-amount" required>{tSafe("giftCards.issue.amount", "Amount")}</Label>
              <CurrencyNumberInput
                id="gift-card-issue-amount"
                currencySymbol={currency.symbol}
                value={amount}
                min={0}
                aria-invalid={Boolean(amountProblem)}
                onValueChange={setAmount}
              />
              <p className={amountProblem ? "text-xs text-status-danger-ink" : "text-xs text-muted-foreground"}>
                {tSafe("giftCards.issue.amountRange", "From {min} to {max}", { min: fp(settings.minValue), max: fp(settings.maxValue) })}
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="gift-card-issue-purpose">{tSafe("giftCards.issue.purpose", "Why it is given")}</Label>
              <NativeSelect id="gift-card-issue-purpose" value={purpose} onChange={(event) => setPurpose(event.target.value as GiftCardIssuePurpose)}>
                {GIFT_CARD_ISSUE_PURPOSES.map((value) => (
                  <option key={value} value={value}>
                    {purposeLabel(value)}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="gift-card-issue-customer">
                {tSafe("giftCards.fields.customer", "Customer")} <span className="text-muted-foreground">{tSafe("giftCards.optional", "(optional)")}</span>
              </Label>
              {customer ? (
                <div className="flex items-center gap-2 rounded-xl border px-3 py-2">
                  <UserCheck className="h-4 w-4 text-action-ink" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{customer.name}</div>
                    <div className="truncate text-xs text-muted-foreground">{customer.phone || customer.email}</div>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    onClick={() => setCustomer(null)}
                    aria-label={tSafe("giftCards.issue.removeCustomer", "Remove the customer")}
                  >
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ) : (
                <div className="relative">
                  <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="gift-card-issue-customer"
                    autoComplete="off"
                    value={customerSearch}
                    onChange={(event) => setCustomerSearch(event.target.value)}
                    placeholder={tSafe("giftCards.issue.customerSearch", "Name, phone or email")}
                    className="ps-9"
                  />
                  {customerHits.length > 0 ? (
                    <div className="absolute z-20 mt-1 max-h-60 w-full overflow-y-auto rounded-card border border-border bg-card shadow-e2">
                      {customerHits.map((row) => (
                        <Button
                          key={row._id}
                          type="button"
                          variant="quiet"
                          className="h-auto w-full flex-col items-start gap-0 whitespace-normal rounded-control px-3 py-2 text-start"
                          onClick={() => {
                            setCustomer(row);
                            if (!recipientEmail.trim() && row.email) setRecipientEmail(row.email);
                            setCustomerSearch("");
                            setCustomerHits([]);
                          }}
                        >
                          <div className="font-medium">{row.name}</div>
                          <div className="text-caption text-ink-3">{row.phone || row.email}</div>
                        </Button>
                      ))}
                    </div>
                  ) : null}
                </div>
              )}
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="gift-card-issue-email">
                {tSafe("giftCards.issue.email", "Email the code to")} <span className="text-muted-foreground">{tSafe("giftCards.optional", "(optional)")}</span>
              </Label>
              <Input
                id="gift-card-issue-email"
                type="email"
                autoComplete="off"
                value={recipientEmail}
                aria-invalid={!emailValid}
                onChange={(event) => setRecipientEmail(event.target.value)}
              />
              {!emailValid ? <p className="text-xs text-status-danger-ink">{tSafe("giftCards.issue.emailInvalid", "Enter an email address")}</p> : null}
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="gift-card-issue-expires">{tSafe("giftCards.issue.expires", "Expires")}</Label>
              <DateField id="gift-card-issue-expires" clearable value={expiresOn} onChange={setExpiresOn} />
              <p className="text-xs text-muted-foreground">{tSafe("giftCards.issue.expiresHint", "Leave it empty for a card that never expires.")}</p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="gift-card-issue-note">
                {tSafe("giftCards.fields.note", "Note")} <span className="text-muted-foreground">{tSafe("giftCards.optional", "(optional)")}</span>
              </Label>
              <Textarea id="gift-card-issue-note" rows={2} maxLength={GIFT_CARD_NOTE_MAX} value={note} onChange={(event) => setNote(event.target.value)} />
            </div>
            {settings.pinRequired ? <p className="text-xs text-muted-foreground">{tSafe("giftCards.issue.pinHint", "The card gets a PIN, shown with its code.")}</p> : null}
          </div>
        )}

        <DialogFooter>
          {issued ? (
            <>
              <Button type="button" variant="secondary" onClick={() => close(false)}>
                {tSafe("giftCards.close", "Close")}
              </Button>
              <Button
                type="button"
                onClick={() => {
                  onOpenChange(false);
                  router.push(`/gift-cards/${issued.card.id}`);
                }}
              >
                {tSafe("giftCards.issue.openCard", "Open the card")}
              </Button>
            </>
          ) : (
            <>
              <Button type="button" variant="secondary" disabled={saving} onClick={() => close(false)}>
                {tSafe("common.cancel", "Cancel")}
              </Button>
              <Button type="button" disabled={!canSubmit} onClick={() => void submit()}>
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Gift className="h-4 w-4" />}
                {tSafe("giftCards.issue.confirm", "Issue the card")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

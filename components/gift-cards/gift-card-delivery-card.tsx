"use client";

import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Mail } from "@/components/icons/i/mail";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { TableFrame } from "@/components/common/table-frame";
import { EmptyState } from "@/components/common/empty-state";
import { StatusBadge } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError, refusalMessage } from "@/lib/api/client";
import type { GiftCardDeliveryKind, GiftCardDeliveryRow, GiftCardDeliveryStatus, GiftCardResendAnswer } from "@/lib/gift-cards/gift-card-delivery-types";
import { GIFT_CARD_SECRET_REASON } from "@/lib/gift-cards/gift-card-rules";
import type { GiftCardView } from "@/lib/gift-cards/gift-cards";

interface GiftCardDeliveryCardProps {
  card: Pick<GiftCardView, "id" | "number" | "status" | "hasPin" | "recipientEmail">;
  deliveries: GiftCardDeliveryRow[];
  /** `gift_cards.reveal`: the email sends the code. */
  canResend: boolean;
  /** Settings → Email is set up: without it nothing can be sent. */
  emailConfigured: boolean;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const secretReasonValid = (text: string) => text.trim().length >= GIFT_CARD_SECRET_REASON.min && text.trim().length <= GIFT_CARD_SECRET_REASON.max;

/**
 * A gift card's emails (R10): every email about the card — its code when it
 * was sold or issued, each resend, each expiry reminder — and whether the mail
 * server took it, read from the email outbox. "Email the code again"
 * (`gift_cards.reveal`, a typed reason, recorded) sends the code to the
 * card's address or a new one, which is saved on the card. The card's PIN is
 * kept only as a hash, so the email never has it — unless the manager asks
 * for a new PIN in the same action, which then goes in the email.
 */
export function GiftCardDeliveryCard({ card, deliveries, canResend, emailConfigured }: GiftCardDeliveryCardProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const router = useRouter();

  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<"card" | "other">("card");
  const [address, setAddress] = useState("");
  const [newPin, setNewPin] = useState(false);
  const [reason, setReason] = useState("");
  const [key, setKey] = useState("");
  const [sending, setSending] = useState(false);

  const resendable = canResend && card.status !== "void" && card.status !== "blocked";
  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" });

  const kindLabel = (kind: GiftCardDeliveryKind) =>
    kind === "issued"
      ? tSafe("giftCards.delivery.kind.issued", "Card code")
      : kind === "resend"
        ? tSafe("giftCards.delivery.kind.resend", "Code sent again")
        : kind === "expiry_reminder"
          ? tSafe("giftCards.delivery.kind.reminder", "Expiry reminder")
          : tSafe("giftCards.delivery.kind.other", "Other");

  const statusLabel = (status: GiftCardDeliveryStatus) => {
    switch (status) {
      case "sent":
        return tSafe("giftCards.delivery.status.sent", "Sent");
      case "failed":
        return tSafe("giftCards.delivery.status.failed", "Failed");
      case "retrying":
        return tSafe("giftCards.delivery.status.retrying", "Retrying");
      case "cancelled":
        return tSafe("giftCards.delivery.status.cancelled", "Cancelled");
      default:
        return tSafe("giftCards.delivery.status.sending", "Sending");
    }
  };

  const openResend = () => {
    setTarget(card.recipientEmail ? "card" : "other");
    setAddress("");
    setNewPin(false);
    setReason("");
    // One key per attempt: a double click or a retry sends one email and sets one PIN.
    setKey(`gift-card-resend-${crypto.randomUUID()}`);
    setOpen(true);
  };

  const typed = address.trim();
  const addressValid = target === "card" ? Boolean(card.recipientEmail) : EMAIL.test(typed);
  const valid = addressValid && secretReasonValid(reason);

  const submit = async () => {
    if (!valid) return;
    setSending(true);
    try {
      const answer = await apiClient.post<GiftCardResendAnswer>(
        `/api/gift-cards/${card.id}/resend`,
        { reason: reason.trim(), ...(target === "other" ? { email: typed } : {}), ...(newPin ? { newPin: true } : {}) },
        { headers: { "Idempotency-Key": key } },
      );
      const status = answer.delivery.status;
      if (status === "sent") {
        toast.success(tSafe("giftCards.resend.sent", "The code was emailed to {email}", { email: answer.to }));
      } else if (status === "failed") {
        toast.error(
          answer.pinChanged
            ? tSafe("giftCards.resend.failedWithPin", "The email to {email} failed. The card has a new PIN now: send the code again with a new PIN.", { email: answer.to })
            : tSafe("giftCards.resend.failedSend", "The email to {email} failed: {error}", { email: answer.to, error: answer.delivery.error || "—" }),
        );
      } else {
        toast.success(tSafe("giftCards.resend.queued", "The email to {email} is on its way; it is tried again if the mail server is busy.", { email: answer.to }));
      }
      setOpen(false);
      router.refresh();
    } catch (error) {
      toast.error(refusalMessage(error) ?? describeApiError(error, tSafe("giftCards.resend.failed", "The code was not emailed")));
    } finally {
      setSending(false);
    }
  };

  return (
    <Card className="min-w-0" data-testid="gift-card-deliveries">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
        <CardTitle className="text-base">{tSafe("giftCards.delivery.title", "Emails")}</CardTitle>
        {resendable ? (
          <Button variant="secondary" size="sm" onClick={openResend} disabled={!emailConfigured}>
            <Mail className="me-1.5 h-4 w-4" />
            {tSafe("giftCards.resend.action", "Email the code again")}
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-3 overflow-x-auto p-0 sm:px-6 sm:pb-6">
        {resendable && !emailConfigured ? (
          <p className="px-6 text-sm text-muted-foreground sm:px-0">{tSafe("giftCards.resend.notConfigured", "Email is not set up. Set it up in Settings → Email to send a card's code.")}</p>
        ) : null}
        {deliveries.length === 0 ? (
          <EmptyState kind="empty" size="sm" icon={<Mail />} title={tSafe("giftCards.delivery.empty", "No email has been sent about this card.")} />
        ) : (
          // The card has no side padding on a phone: the frame keeps the inset the rest of the card has.
          <TableFrame bare className="mx-6 sm:mx-0">
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("giftCards.columns.date", "Date")}</TableHead>
                <TableHead>{tSafe("giftCards.delivery.columns.what", "Email")}</TableHead>
                <TableHead>{tSafe("giftCards.delivery.columns.to", "To")}</TableHead>
                <TableHead>{tSafe("giftCards.delivery.columns.status", "Status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {deliveries.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="whitespace-nowrap text-sm">{when(row.at)}</TableCell>
                  <TableCell className="whitespace-nowrap">{kindLabel(row.kind)}</TableCell>
                  <TableCell className="break-all text-sm">{row.to}</TableCell>
                  <TableCell className="min-w-[160px]">
                    <StatusBadge domain="giftCardDelivery" state={row.status} label={statusLabel(row.status)} />
                    {row.status === "sent" && row.sentAt ? <div className="mt-1 text-xs text-muted-foreground">{when(row.sentAt)}</div> : null}
                    {row.hardBounce ? (
                      <div className="mt-1 text-xs text-status-danger-ink">{tSafe("giftCards.delivery.hardBounce", "The address was refused")}</div>
                    ) : row.error ? (
                      <div className="mt-1 text-xs text-muted-foreground">{row.error}</div>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </TableFrame>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={(next) => (next ? null : setOpen(false))}>
        <DialogContent className="grid-cols-1">
          <DialogHeader>
            <DialogTitle>{tSafe("giftCards.resend.title", "Email the code of gift card {number}", { number: card.number })}</DialogTitle>
            <DialogDescription>{tSafe("giftCards.resend.hint", "For a holder who lost the email or the receipt. The email has the card's code and balance.")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-2">
            <div className="flex gap-2 rounded-md border border-status-warning-line bg-status-warning-soft px-3 py-2 text-sm text-status-warning-ink">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <p>{tSafe("giftCards.resend.warning", "Whoever has the code can spend the card. Send it only to the card's holder; sending it is recorded.")}</p>
            </div>
            <RadioGroup value={target} onValueChange={(value) => setTarget(value as "card" | "other")} className="grid gap-2">
              {card.recipientEmail ? (
                <Label htmlFor="gift-card-resend-card" className="flex cursor-pointer items-center gap-2 rounded-md border p-3 font-normal">
                  <RadioGroupItem id="gift-card-resend-card" value="card" />
                  <span className="min-w-0 break-all">{tSafe("giftCards.resend.toCard", "The card's address: {email}", { email: card.recipientEmail })}</span>
                </Label>
              ) : null}
              <Label htmlFor="gift-card-resend-other" className="flex cursor-pointer items-center gap-2 rounded-md border p-3 font-normal">
                <RadioGroupItem id="gift-card-resend-other" value="other" />
                {tSafe("giftCards.resend.toOther", "Another address")}
              </Label>
            </RadioGroup>
            {target === "other" ? (
              <div className="grid gap-1.5">
                <Label htmlFor="gift-card-resend-email" required>{tSafe("giftCards.resend.email", "Email address")}</Label>
                <Input id="gift-card-resend-email" type="email" autoComplete="off" maxLength={320} value={address} onChange={(event) => setAddress(event.target.value)} />
                <p className="text-xs text-muted-foreground">{tSafe("giftCards.resend.emailSaved", "Saved on the card as its address.")}</p>
              </div>
            ) : null}
            <div className="grid gap-1.5">
              <Label htmlFor="gift-card-resend-pin" className="flex cursor-pointer items-start gap-2 font-normal">
                <Checkbox id="gift-card-resend-pin" checked={newPin} onCheckedChange={(next) => setNewPin(next === true)} className="mt-0.5" />
                <span>{tSafe("giftCards.resend.newPin", "Set a new PIN and put it in the email")}</span>
              </Label>
              <p className="text-xs text-muted-foreground">
                {card.hasPin
                  ? tSafe("giftCards.resend.pinHint", "The card's PIN is kept only in a form that cannot be read back, so the email cannot include it. A new PIN replaces the old one.")
                  : tSafe("giftCards.resend.pinHintNone", "The card has no PIN. A new PIN is then asked for whenever the card is used.")}
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="gift-card-resend-reason" required>{tSafe("giftCards.secretReason.label", "Why")}</Label>
              <Input id="gift-card-resend-reason" autoComplete="off" maxLength={GIFT_CARD_SECRET_REASON.max} value={reason} onChange={(event) => setReason(event.target.value)} />
              <p className="text-xs text-muted-foreground">
                {tSafe("giftCards.secretReason.hint", "At least {min} characters. Kept in the activity log with your name.", { min: GIFT_CARD_SECRET_REASON.min })}
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              {tSafe("common.cancel", "Cancel")}
            </Button>
            <Button type="button" disabled={sending || !valid} onClick={() => void submit()}>
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
              {tSafe("giftCards.resend.confirm", "Send the email")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

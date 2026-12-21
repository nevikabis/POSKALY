"use client";

import { useImperativeHandle, useState, type Ref } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { Loader2 } from "@/components/icons/i/loader-2";
import { NotebookPen } from "@/components/icons/i/notebook-pen";
import { Printer } from "@/components/icons/i/printer";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError, refusalMessage } from "@/lib/api/client";
import { GIFT_CARD_EXTEND_REASON, GIFT_CARD_NOTE_MAX, GIFT_CARD_SECRET_REASON, type GiftCardStatusLike } from "@/lib/gift-cards/gift-card-rules";
import { renderGiftCardSlipHtml, type GiftCardSlipData } from "@/lib/gift-cards/gift-card-slip";
import { printHtmlInBrowser } from "@/lib/pos/receipt-print";
import { useCurrencyFormatter } from "@/providers/currency-provider";

export interface GiftCardManageCard {
  id: string;
  number: string;
  currency: string;
  status: GiftCardStatusLike;
  expiresAt: string | null;
  note: string;
}

/** What the card page's ⋯ menu calls: the dialogs live here, the entries live in the menu. */
export interface GiftCardManageHandle {
  openNote: () => void;
  openExtend: () => void;
  openSlip: () => void;
}

/** Whether "Extend expiry" applies: a card with a date that is neither void nor expired (breakage took an expired card's money). */
export function giftCardExtendable(card: Pick<GiftCardManageCard, "expiresAt" | "status">, can: { manage: boolean }): boolean {
  return can.manage && Boolean(card.expiresAt) && card.status !== "void" && card.status !== "expired";
}

const between = (text: string, bounds: { min: number; max: number }) => text.trim().length >= bounds.min && text.trim().length <= bounds.max;

/** "2026-10-19" in the browser's calendar: the date input's own form. */
function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function nextDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return localDay(new Date(y!, m! - 1, d! + 1));
}

/**
 * The card page's own edits (R12, G13), apart from the money actions:
 * - "Edit note" (`gift_cards.manage`): what the business keeps about the card.
 * - "Extend expiry" (`gift_cards.manage`, a reason): a later last day, never
 *   earlier than today or the date it has. No money moves; the activity log
 *   keeps it.
 * - "Print slip" (`gift_cards.reveal`, a reason, as Show code): number,
 *   balance, expiry and the code as a barcode. The code is read for the print
 *   and kept in no state.
 */
export function GiftCardManageActions({
  card,
  storeName,
  handle,
}: {
  card: GiftCardManageCard;
  storeName?: string | null;
  /** The menu's way in: note, expiry and slip open their dialogs from there. */
  handle: Ref<GiftCardManageHandle>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const router = useRouter();
  const fp = useCurrencyFormatter(card.currency);

  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [noteSaving, setNoteSaving] = useState(false);

  const [extendOpen, setExtendOpen] = useState(false);
  const [extendDay, setExtendDay] = useState("");
  const [extendReason, setExtendReason] = useState("");
  const [extendKey, setExtendKey] = useState("");
  const [extending, setExtending] = useState(false);

  const [slipOpen, setSlipOpen] = useState(false);
  const [slipReason, setSlipReason] = useState("");
  const [printing, setPrinting] = useState(false);

  const day = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium" });
  const earliestDay = (() => {
    const today = localDay(new Date());
    const current = card.expiresAt ? localDay(new Date(card.expiresAt)) : today;
    return nextDay(current > today ? current : today);
  })();

  const openNote = () => {
    setNoteDraft(card.note);
    setNoteOpen(true);
  };

  const saveNote = async () => {
    setNoteSaving(true);
    try {
      await apiClient.patch(`/api/gift-cards/${card.id}`, { note: noteDraft.trim() });
      toast.success(tSafe("giftCards.note.saved", "Note saved"));
      setNoteOpen(false);
      router.refresh();
    } catch (error) {
      toast.error(refusalMessage(error) ?? describeApiError(error, tSafe("giftCards.note.failed", "The note was not saved")));
    } finally {
      setNoteSaving(false);
    }
  };

  const openExtend = () => {
    setExtendDay("");
    setExtendReason("");
    // One key per attempt: a double click or a retry moves the date once.
    setExtendKey(`gift-card-expiry-${crypto.randomUUID()}`);
    setExtendOpen(true);
  };

  useImperativeHandle(handle, () => ({ openNote, openExtend, openSlip: () => setSlipOpen(true) }));

  const extendValid = /^\d{4}-\d{2}-\d{2}$/.test(extendDay) && extendDay >= earliestDay && between(extendReason, GIFT_CARD_EXTEND_REASON);

  const submitExtend = async () => {
    if (!extendValid) return;
    setExtending(true);
    try {
      await apiClient.post(`/api/gift-cards/${card.id}/expiry`, { day: extendDay, reason: extendReason.trim() }, { headers: { "Idempotency-Key": extendKey } });
      toast.success(tSafe("giftCards.extend.done", "Gift card {number} now lasts until {date}", { number: card.number, date: day(`${extendDay}T12:00:00`) }));
      setExtendOpen(false);
      router.refresh();
    } catch (error) {
      toast.error(refusalMessage(error) ?? describeApiError(error, tSafe("giftCards.extend.failed", "The expiry was not changed")));
    } finally {
      setExtending(false);
    }
  };

  const closeSlip = (next: boolean) => {
    if (next) return;
    setSlipReason("");
    setSlipOpen(false);
  };

  const printSlip = async () => {
    if (!between(slipReason, GIFT_CARD_SECRET_REASON)) return;
    setPrinting(true);
    try {
      const slip = await apiClient.post<GiftCardSlipData>(`/api/gift-cards/${card.id}/slip`, { reason: slipReason.trim() });
      const html = renderGiftCardSlipHtml(slip, {
        fp,
        day,
        storeName,
        labels: {
          title: tSafe("giftCards.slip.title", "Gift card"),
          number: tSafe("giftCards.fields.number", "Number"),
          balance: tSafe("giftCards.fields.balance", "Balance"),
          expires: tSafe("giftCards.fields.expires", "Expires"),
          never: tSafe("giftCards.never", "Never"),
          code: tSafe("giftCards.fields.code", "Code"),
          pinNote: tSafe("giftCards.slip.pinNote", "Paying with this card asks for its PIN."),
          keepSafe: tSafe("giftCards.slip.keepSafe", "Keep this slip safe: whoever has the code can spend the card."),
        },
      });
      if (!printHtmlInBrowser(html, `${card.number}`)) throw new Error("print");
      closeSlip(false);
    } catch (error) {
      toast.error(refusalMessage(error) ?? describeApiError(error, tSafe("giftCards.slip.failed", "The slip could not be printed")));
    } finally {
      setPrinting(false);
    }
  };

  return (
    <>
      {/* Note */}
      <Dialog open={noteOpen} onOpenChange={(next) => (next ? null : setNoteOpen(false))}>
        <DialogContent className="grid-cols-1">
          <DialogHeader>
            <DialogTitle>{tSafe("giftCards.note.title", "Note on gift card {number}", { number: card.number })}</DialogTitle>
            <DialogDescription>{tSafe("giftCards.note.hint", "For the business only: never printed or shown at the till. Leave it empty to clear it.")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5 py-2">
            <Label htmlFor="gift-card-note">{tSafe("giftCards.fields.note", "Note")}</Label>
            <Textarea id="gift-card-note" rows={3} maxLength={GIFT_CARD_NOTE_MAX} value={noteDraft} onChange={(event) => setNoteDraft(event.target.value)} />
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setNoteOpen(false)} disabled={noteSaving}>
              {tSafe("common.cancel", "Cancel")}
            </Button>
            <Button type="button" disabled={noteSaving || noteDraft.trim() === card.note} onClick={() => void saveNote()}>
              {noteSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <NotebookPen className="h-4 w-4" />}
              {tSafe("giftCards.note.save", "Save note")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Extend expiry */}
      <Dialog open={extendOpen} onOpenChange={(next) => (next ? null : setExtendOpen(false))}>
        <DialogContent className="grid-cols-1">
          <DialogHeader>
            <DialogTitle>{tSafe("giftCards.extend.title", "Extend gift card {number}", { number: card.number })}</DialogTitle>
            <DialogDescription>
              {tSafe("giftCards.extend.hint", "It now expires on {date}. Pick a later last day: the card lasts to its end. Nothing on the card's balance changes, and the activity log keeps the reason.", {
                date: card.expiresAt ? day(card.expiresAt) : "—",
              })}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 py-2">
            <div className="grid gap-1.5">
              <Label htmlFor="gift-card-extend-day" required>{tSafe("giftCards.extend.day", "New last day")}</Label>
              <div className="w-48"><DateField id="gift-card-extend-day" value={extendDay} onChange={setExtendDay} disableBefore={new Date(`${earliestDay}T00:00:00`)} /></div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="gift-card-extend-reason" required>{tSafe("giftCards.void.reason", "Reason")}</Label>
              <Textarea
                id="gift-card-extend-reason"
                rows={2}
                maxLength={GIFT_CARD_EXTEND_REASON.max}
                value={extendReason}
                onChange={(event) => setExtendReason(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {tSafe("giftCards.secretReason.hint", "At least {min} characters. Kept in the activity log with your name.", { min: GIFT_CARD_EXTEND_REASON.min })}
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setExtendOpen(false)} disabled={extending}>
              {tSafe("common.cancel", "Cancel")}
            </Button>
            <Button type="button" disabled={extending || !extendValid} onClick={() => void submitExtend()}>
              {extending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarClock className="h-4 w-4" />}
              {tSafe("giftCards.extend.action", "Extend expiry")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Print slip */}
      <Dialog open={slipOpen} onOpenChange={closeSlip}>
        <DialogContent className="grid-cols-1">
          <DialogHeader>
            <DialogTitle>{tSafe("giftCards.slip.dialogTitle", "Print a slip for gift card {number}", { number: card.number })}</DialogTitle>
            <DialogDescription>
              {tSafe("giftCards.slip.hint", "The slip shows the card's number, balance and expiry, and its code as a barcode. Whoever has it can spend the card: print it only for the card's holder. Printing it is recorded.")}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5 py-2">
            <Label htmlFor="gift-card-slip-reason" required>{tSafe("giftCards.secretReason.label", "Why")}</Label>
            <Input
              id="gift-card-slip-reason"
              autoComplete="off"
              maxLength={GIFT_CARD_SECRET_REASON.max}
              value={slipReason}
              onChange={(event) => setSlipReason(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {tSafe("giftCards.secretReason.hint", "At least {min} characters. Kept in the activity log with your name.", { min: GIFT_CARD_SECRET_REASON.min })}
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => closeSlip(false)} disabled={printing}>
              {tSafe("common.cancel", "Cancel")}
            </Button>
            <Button type="button" disabled={printing || !between(slipReason, GIFT_CARD_SECRET_REASON)} onClick={() => void printSlip()}>
              {printing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />}
              {tSafe("giftCards.slip.confirm", "Print")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

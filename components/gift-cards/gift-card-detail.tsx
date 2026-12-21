"use client";

import { useMemo, useRef, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Ban } from "@/components/icons/i/ban";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { Copy } from "@/components/icons/i/copy";
import { Eye } from "@/components/icons/i/eye";
import { Gift } from "@/components/icons/i/gift";
import { KeyRound } from "@/components/icons/i/key-round";
import { Loader2 } from "@/components/icons/i/loader-2";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { NotebookPen } from "@/components/icons/i/notebook-pen";
import { Printer } from "@/components/icons/i/printer";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { ShieldOff } from "@/components/icons/i/shield-off";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import Link from "@/components/language/link";
import { IconTile } from "@/components/common/icon-tile";
import { FactList, type Fact } from "@/components/common/fact-list";
import { PageShell } from "@/components/common/page-shell";
import { RecordHeader } from "@/components/common/record-header";
import { RecordLayout } from "@/components/common/record-layout";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { GiftCardHistory } from "@/components/gift-cards/gift-card-history";
import { GiftCardManageActions, giftCardExtendable, type GiftCardManageHandle } from "@/components/gift-cards/gift-card-manage-actions";
import { GiftCardStatusBadge } from "@/components/gift-cards/gift-card-ui";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError, refusalMessage } from "@/lib/api/client";
import { GIFT_CARD_BLOCK_REASON_MAX, GIFT_CARD_SECRET_REASON, giftCardBlockable, maskGiftCardCode } from "@/lib/gift-cards/gift-card-rules";
import type { GiftCardTxRow, GiftCardView } from "@/lib/gift-cards/gift-cards";
import { cn } from "@/lib/utils";
import { useCurrencyFormatter } from "@/providers/currency-provider";

interface GiftCardDetailProps {
  card: GiftCardView & { customerName: string | null; blockedAt: string | null; blockedByName: string | null; blockReason: string | null };
  transactions: GiftCardTxRow[];
  /** Where the history's next page starts (R12, G13); null when the first page is all of it. */
  historyCursor: string | null;
  /** Digits in a random new PIN (Settings → Gift cards, R12). */
  pinLength: number;
  /** Printed at the top of a card slip. */
  storeName?: string | null;
  can: { manage: boolean; void: boolean; block: boolean; reveal: boolean; viewSales: boolean; viewCustomers: boolean };
}

type Revealed = { number: string; code: string };

const secretReasonValid = (text: string) => text.trim().length >= GIFT_CARD_SECRET_REASON.min && text.trim().length <= GIFT_CARD_SECRET_REASON.max;

/**
 * One gift card (`gift_cards.manage`): its facts, every movement of its
 * balance, and the manager's actions. "Show code" gives a holder who lost the
 * receipt their code again, and "New PIN" shows a new PIN once — both
 * `gift_cards.reveal` (R3), with a typed reason that goes into the activity
 * log; the code lives only in the dialog that shows it. "Block" stops a lost
 * or stolen card, spent or not, and "Unblock" lets it be spent again
 * (`gift_cards.block`, R2). "Void" takes an unspent or blocked card's
 * balance off (`gift_cards.void`). The note, the expiry and the card slip are
 * GiftCardManageActions', the paged history GiftCardHistory's (R12, G13).
 */
export function GiftCardDetail({ card, transactions, historyCursor, pinLength, storeName, can }: GiftCardDetailProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const router = useRouter();
  const fp = useCurrencyFormatter(card.currency);
  const manage = useRef<GiftCardManageHandle>(null);
  const history = useMemo(() => ({ transactions, nextCursor: historyCursor }), [transactions, historyCursor]);

  const [voidOpen, setVoidOpen] = useState(false);
  const [voidReason, setVoidReason] = useState("");
  const [voidKey, setVoidKey] = useState("");
  const [voiding, setVoiding] = useState(false);

  const [blockMode, setBlockMode] = useState<"block" | "unblock" | null>(null);
  const [blockReason, setBlockReason] = useState("");
  const [blockKey, setBlockKey] = useState("");
  const [blocking, setBlocking] = useState(false);

  const [revealOpen, setRevealOpen] = useState(false);
  const [revealReason, setRevealReason] = useState("");
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  const [revealing, setRevealing] = useState(false);

  const [pinOpen, setPinOpen] = useState(false);
  const [pinDraft, setPinDraft] = useState("");
  const [pinReason, setPinReason] = useState("");
  const [newPin, setNewPin] = useState<string | null>(null);
  const [pinSaving, setPinSaving] = useState(false);

  const purposeLabel = (purpose: NonNullable<GiftCardView["issuePurpose"]>) =>
    purpose === "promotion"
      ? tSafe("giftCards.purpose.promotion", "Promotion")
      : purpose === "compensation"
        ? tSafe("giftCards.purpose.compensation", "Compensation")
        : tSafe("giftCards.purpose.other", "Other");

  const when = (iso: string | null) => (iso ? format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" }) : "—");
  const day = (iso: string | null) => (iso ? format.dateTime(new Date(iso), { dateStyle: "medium" }) : "—");

  const canVoid = can.void && card.voidable;
  const canBlock = can.block && giftCardBlockable(card);
  const canUnblock = can.block && card.status === "blocked";
  const canExtend = giftCardExtendable(card, can);
  // Shown only when it has at least one item (a void card hides New PIN and Print slip).
  const hasMenu = (can.reveal && card.status !== "void") || can.manage || canExtend || canBlock || canUnblock || canVoid;

  const openBlock = (mode: "block" | "unblock") => {
    setBlockReason("");
    // One key per attempt: a double click or a retry blocks once.
    setBlockKey(`gift-card-${mode}-${crypto.randomUUID()}`);
    setBlockMode(mode);
  };

  const submitBlock = async () => {
    const reason = blockReason.trim();
    if (!reason || !blockMode) return;
    setBlocking(true);
    try {
      await apiClient.post(`/api/gift-cards/${card.id}/${blockMode}`, { reason }, { headers: { "Idempotency-Key": blockKey } });
      toast.success(
        blockMode === "block"
          ? tSafe("giftCards.block.done", "Gift card {number} blocked", { number: card.number })
          : tSafe("giftCards.unblock.done", "Gift card {number} unblocked", { number: card.number }),
      );
      setBlockMode(null);
      router.refresh();
    } catch (error) {
      toast.error(
        refusalMessage(error) ??
          describeApiError(
            error,
            blockMode === "block"
              ? tSafe("giftCards.block.failed", "The gift card was not blocked")
              : tSafe("giftCards.unblock.failed", "The gift card was not unblocked"),
          ),
      );
    } finally {
      setBlocking(false);
    }
  };

  const openVoid = () => {
    setVoidReason("");
    // One key per attempt: a double click or a retry voids once.
    setVoidKey(`gift-card-void-${crypto.randomUUID()}`);
    setVoidOpen(true);
  };

  const submitVoid = async () => {
    const reason = voidReason.trim();
    if (!reason) return;
    setVoiding(true);
    try {
      await apiClient.post(`/api/gift-cards/${card.id}/void`, { reason }, { headers: { "Idempotency-Key": voidKey } });
      toast.success(tSafe("giftCards.void.done", "Gift card {number} voided", { number: card.number }));
      setVoidOpen(false);
      router.refresh();
    } catch (error) {
      toast.error(refusalMessage(error) ?? describeApiError(error, tSafe("giftCards.void.failed", "The gift card was not voided")));
    } finally {
      setVoiding(false);
    }
  };

  const closeReveal = (next: boolean) => {
    if (next) return;
    // The code leaves state with the dialog.
    setRevealed(null);
    setRevealReason("");
    setRevealOpen(false);
  };

  const reveal = async () => {
    if (!secretReasonValid(revealReason)) return;
    setRevealing(true);
    try {
      setRevealed(await apiClient.post<Revealed>(`/api/gift-cards/${card.id}/reveal`, { reason: revealReason.trim() }));
    } catch (error) {
      toast.error(refusalMessage(error) ?? describeApiError(error, tSafe("giftCards.reveal.failed", "The code could not be shown")));
    } finally {
      setRevealing(false);
    }
  };

  const copyCode = async () => {
    if (!revealed) return;
    try {
      await navigator.clipboard.writeText(revealed.code);
      toast.success(tSafe("giftCards.reveal.copied", "Code copied"));
    } catch {
      toast.error(tSafe("giftCards.reveal.copyFailed", "The code could not be copied"));
    }
  };

  const openPin = () => {
    setPinDraft("");
    setPinReason("");
    setNewPin(null);
    setPinOpen(true);
  };

  const closePin = (next: boolean) => {
    if (next) return;
    setPinDraft("");
    setPinReason("");
    setNewPin(null);
    setPinOpen(false);
  };

  const pinValid = pinDraft === "" || /^\d{4,8}$/.test(pinDraft);

  const submitPin = async () => {
    if (!pinValid || !secretReasonValid(pinReason)) return;
    setPinSaving(true);
    try {
      const reason = pinReason.trim();
      const result = await apiClient.post<{ number: string; pin: string }>(`/api/gift-cards/${card.id}/pin`, pinDraft ? { pin: pinDraft, reason } : { reason });
      setPinDraft("");
      setPinReason("");
      setNewPin(result.pin);
      router.refresh();
    } catch (error) {
      toast.error(refusalMessage(error) ?? describeApiError(error, tSafe("giftCards.pin.failed", "The PIN was not changed")));
    } finally {
      setPinSaving(false);
    }
  };

  const facts: Fact[] = [
    { key: "code", label: tSafe("giftCards.fields.code", "Code"), value: <span className="font-mono">{maskGiftCardCode(card.last4)}</span> },
    { key: "loaded", label: tSafe("giftCards.fields.loaded", "Loaded"), value: <span className="tabular-nums">{fp(card.loaded)}</span> },
    card.source === "sale"
      ? {
          key: "source",
          label: tSafe("giftCards.fields.issuedOn", "Sold on"),
          value:
            card.issuedSaleId && card.issuedSaleNumber && can.viewSales ? (
              <Link href={`/sales/${card.issuedSaleId}`} className="font-mono underline-offset-4 hover:underline">
                {card.issuedSaleNumber}
              </Link>
            ) : (
              <span className="font-mono">{card.issuedSaleNumber || "—"}</span>
            ),
        }
      : {
          // R6: a card given from the back office, or brought in from a file.
          key: "source",
          label: tSafe("giftCards.fields.source", "Source"),
          value:
            card.source === "import"
              ? tSafe("giftCards.source.import", "Imported")
              : card.issuePurpose
                ? tSafe("giftCards.source.backofficeFor", "Issued from the back office: {purpose}", { purpose: purposeLabel(card.issuePurpose) })
                : tSafe("giftCards.source.backoffice", "Issued from the back office"),
        },
    { key: "issued", label: tSafe("giftCards.fields.issued", "Issued"), value: `${day(card.issuedAt)}${card.issuedByName ? ` · ${card.issuedByName}` : ""}` },
    {
      key: "buyer",
      label: card.source === "sale" ? tSafe("giftCards.fields.buyer", "Buyer") : tSafe("giftCards.fields.customer", "Customer"),
      value:
        card.customerId && can.viewCustomers ? (
          <Link href={`/customers/${card.customerId}`} className="underline-offset-4 hover:underline">
            {card.customerName || tSafe("giftCards.fields.customer", "Customer")}
          </Link>
        ) : (
          card.customerName || (card.source === "sale" ? tSafe("giftCards.walkIn", "Walk-in") : "—")
        ),
    },
    { key: "pin", label: tSafe("giftCards.fields.pin", "PIN"), value: card.hasPin ? tSafe("giftCards.yes", "Yes") : tSafe("giftCards.no", "No") },
    { key: "recipient", label: tSafe("giftCards.fields.recipient", "Sent to"), value: card.recipientEmail ? <span className="break-all">{card.recipientEmail}</span> : null },
    { key: "lastUsed", label: tSafe("giftCards.fields.lastUsed", "Last used"), value: card.lastUsedAt ? day(card.lastUsedAt) : null },
    { key: "voidedBy", label: tSafe("giftCards.fields.voidedBy", "Voided by"), value: card.status === "void" ? `${card.voidedByName || "—"} · ${day(card.voidedAt)}` : null },
    { key: "voidReason", label: tSafe("giftCards.fields.voidReason", "Void reason"), value: card.status === "void" ? card.voidReason || "—" : null },
    { key: "blockedBy", label: tSafe("giftCards.fields.blockedBy", "Blocked by"), value: card.status === "blocked" ? `${card.blockedByName || "—"} · ${day(card.blockedAt)}` : null },
    { key: "blockReason", label: tSafe("giftCards.fields.blockReason", "Block reason"), value: card.status === "blocked" ? card.blockReason || "—" : null },
    { key: "note", label: tSafe("giftCards.fields.note", "Note"), value: card.note || null },
  ];

  return (
    <PageShell data-testid="gift-card-detail">
      <RecordHeader
        title={<span className="font-mono">{card.number}</span>}
        thumb={<IconTile icon={<Gift />} className="size-full rounded-card [&_svg:not([class*='size-'])]:size-7" />}
        status={<GiftCardStatusBadge status={card.status} />}
        meta={tSafe("giftCards.detail.description", "{masked} · issued {date}", { masked: maskGiftCardCode(card.last4), date: day(card.issuedAt) })}
        secondary={[
          can.reveal ? (
            <Button key="reveal" variant="outline" onClick={() => setRevealOpen(true)}>
              <Eye aria-hidden />
              {tSafe("giftCards.reveal.action", "Show code")}
            </Button>
          ) : undefined,
        ]}
        more={
          hasMenu ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="secondary" size="icon" aria-label={tSafe("glowUp.giftCards.more", "More actions")}>
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {can.reveal && card.status !== "void" ? (
                  <DropdownMenuItem onSelect={openPin}>
                    <KeyRound className="h-4 w-4" />
                    {tSafe("giftCards.pin.action", "New PIN")}
                  </DropdownMenuItem>
                ) : null}
                {can.manage ? (
                  <DropdownMenuItem onSelect={() => manage.current?.openNote()}>
                    <NotebookPen className="h-4 w-4" />
                    {tSafe("giftCards.note.action", "Edit note")}
                  </DropdownMenuItem>
                ) : null}
                {canExtend ? (
                  <DropdownMenuItem onSelect={() => manage.current?.openExtend()}>
                    <CalendarClock className="h-4 w-4" />
                    {tSafe("giftCards.extend.action", "Extend expiry")}
                  </DropdownMenuItem>
                ) : null}
                {can.reveal && card.status !== "void" ? (
                  <DropdownMenuItem onSelect={() => manage.current?.openSlip()}>
                    <Printer className="h-4 w-4" />
                    {tSafe("giftCards.slip.action", "Print slip")}
                  </DropdownMenuItem>
                ) : null}
                {canBlock ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => openBlock("block")}>
                      <ShieldOff className="h-4 w-4" />
                      {tSafe("giftCards.block.action", "Block")}
                    </DropdownMenuItem>
                  </>
                ) : null}
                {canUnblock ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => openBlock("unblock")}>
                      <ShieldCheck className="h-4 w-4" />
                      {tSafe("giftCards.unblock.action", "Unblock")}
                    </DropdownMenuItem>
                  </>
                ) : null}
                {canVoid ? (
                  <>
                    {canBlock || canUnblock ? null : <DropdownMenuSeparator />}
                    <DropdownMenuItem variant="destructive" onSelect={openVoid}>
                      <Ban className="h-4 w-4" />
                      {tSafe("giftCards.void.action", "Void")}
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null
        }
      >
        {/* Balance first, as the hero of the strip: the figure someone opens a card for. Status is in the header, the buyer in the facts. */}
        <StatStrip data-testid="gift-card-figures">
          <StatStripCell label={tSafe("giftCards.fields.balance", "Balance")} value={fp(card.balance)} strong />
          <StatStripCell label={tSafe("giftCards.fields.initialValue", "Initial value")} value={fp(card.initialValue)} />
          <StatStripCell label={tSafe("giftCards.fields.spent", "Spent")} value={fp(card.redeemed)} />
          <StatStripCell label={tSafe("giftCards.fields.expires", "Expires")} value={card.expiresAt ? day(card.expiresAt) : tSafe("giftCards.never", "Never")} />
        </StatStrip>
      </RecordHeader>

      {card.status === "void" ? (
        <div className="rounded-card border border-status-danger-line bg-status-danger-soft px-4 py-3 text-small text-status-danger-ink">
          {tSafe("giftCards.detail.voidBanner", "Voided {when} by {by}: {reason}", {
            when: when(card.voidedAt),
            by: card.voidedByName || "—",
            reason: card.voidReason || "—",
          })}
        </div>
      ) : null}

      {card.status === "blocked" ? (
        <div className="rounded-card border border-status-danger-line bg-status-danger-soft px-4 py-3 text-small text-status-danger-ink">
          {tSafe("giftCards.detail.blockedBanner", "Blocked {when} by {by}: {reason}. It cannot be spent or reloaded; money a return gives back still goes onto it.", {
            when: when(card.blockedAt),
            by: card.blockedByName || "—",
            reason: card.blockReason || "—",
          })}
        </div>
      ) : null}

      <RecordLayout rail={<FactList title={tSafe("giftCards.detail.factsTitle", "Card")} facts={facts} />} railLabel={tSafe("giftCards.detail.factsTitle", "Card")}>
        {/* R12 (G13): paged, not the last 500 rows. */}
        <GiftCardHistory cardId={card.id} currency={card.currency} initial={history} canViewSales={can.viewSales} />
      </RecordLayout>

      {/* R12 (G13): the dialogs of note, expiry and the card slip; their entries are in the ⋯ menu above. */}
      <GiftCardManageActions card={card} storeName={storeName} handle={manage} />

      {/* Void */}
      <Dialog open={voidOpen} onOpenChange={(next) => (next ? null : setVoidOpen(false))}>
        <DialogContent className="grid-cols-1">
          <DialogHeader>
            <DialogTitle>{tSafe("giftCards.void.title", "Void gift card {number}", { number: card.number })}</DialogTitle>
            <DialogDescription>
              {tSafe("giftCards.void.hint", "Its balance of {amount} comes off and the card can no longer be spent. This cannot be undone.", { amount: fp(card.balance) })}{" "}
              {card.customerId
                ? tSafe("giftCards.void.toCredit", "The balance moves to {customer}'s store credit.", { customer: card.customerName || tSafe("giftCards.fields.customer", "Customer") })
                : tSafe("giftCards.void.toIncome", "No customer on this card: the balance becomes the business's income. A card sold by mistake is taken back through its sale instead.")}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5 py-2">
            <Label htmlFor="gift-card-void-reason" required>{tSafe("giftCards.void.reason", "Reason")}</Label>
            <Textarea id="gift-card-void-reason" rows={2} maxLength={500} value={voidReason} onChange={(event) => setVoidReason(event.target.value)} />
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setVoidOpen(false)} disabled={voiding}>
              {tSafe("common.cancel", "Cancel")}
            </Button>
            <Button type="button" variant="destructive" disabled={voiding || !voidReason.trim()} onClick={() => void submitVoid()}>
              {voiding ? <Loader2 className="h-4 w-4 animate-spin" /> : <Ban className="h-4 w-4" />}
              {tSafe("giftCards.void.confirm", "Void card")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Block / unblock */}
      <Dialog open={blockMode !== null} onOpenChange={(next) => (next ? null : setBlockMode(null))}>
        <DialogContent className="grid-cols-1">
          <DialogHeader>
            <DialogTitle>
              {blockMode === "unblock"
                ? tSafe("giftCards.unblock.title", "Unblock gift card {number}", { number: card.number })
                : tSafe("giftCards.block.title", "Block gift card {number}", { number: card.number })}
            </DialogTitle>
            <DialogDescription>
              {blockMode === "unblock"
                ? tSafe("giftCards.unblock.hint", "Whoever holds the card can spend its balance of {amount} again.", { amount: fp(card.balance) })
                : tSafe(
                    "giftCards.block.hint",
                    "For a lost or stolen card. Its balance of {amount} stays on it, but nobody can spend or reload it until it is unblocked. Money a return gives back still goes onto it. To give the balance to the buyer, void it once blocked.",
                    { amount: fp(card.balance) },
                  )}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5 py-2">
            <Label htmlFor="gift-card-block-reason" required>{tSafe("giftCards.void.reason", "Reason")}</Label>
            <Textarea
              id="gift-card-block-reason"
              rows={2}
              maxLength={GIFT_CARD_BLOCK_REASON_MAX}
              value={blockReason}
              onChange={(event) => setBlockReason(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setBlockMode(null)} disabled={blocking}>
              {tSafe("common.cancel", "Cancel")}
            </Button>
            <Button type="button" variant={blockMode === "unblock" ? "default" : "destructive"} disabled={blocking || !blockReason.trim()} onClick={() => void submitBlock()}>
              {blocking ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : blockMode === "unblock" ? (
                <ShieldCheck className="h-4 w-4" />
              ) : (
                <ShieldOff className="h-4 w-4" />
              )}
              {blockMode === "unblock" ? tSafe("giftCards.unblock.confirm", "Unblock card") : tSafe("giftCards.block.confirm", "Block card")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Show code */}
      <Dialog open={revealOpen} onOpenChange={closeReveal}>
        <DialogContent className="grid-cols-1">
          <DialogHeader>
            <DialogTitle>{tSafe("giftCards.reveal.title", "Code of gift card {number}", { number: card.number })}</DialogTitle>
            <DialogDescription>{tSafe("giftCards.reveal.hint", "For giving the holder their code again, for example after a lost receipt.")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 py-2">
            <div className="flex gap-2 rounded-lg border border-status-warning-line bg-status-warning-soft p-3 text-sm text-status-warning-ink">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <p>{tSafe("giftCards.reveal.warning", "Whoever has the code can spend the card. Give it only to the card's holder; showing it is recorded.")}</p>
            </div>
            {!revealed ? (
              <SecretReasonField id="gift-card-reveal-reason" value={revealReason} onChange={setRevealReason} />
            ) : null}
            {revealed ? (
              <div className="flex items-center gap-2 rounded-lg border p-3">
                <code className="min-w-0 flex-1 break-all font-mono text-lg font-semibold tracking-wider" data-testid="gift-card-code">
                  {revealed.code}
                </code>
                <Button type="button" variant="secondary" size="sm" onClick={() => void copyCode()}>
                  <Copy className="h-4 w-4" />
                  {tSafe("giftCards.reveal.copy", "Copy")}
                </Button>
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => closeReveal(false)}>
              {tSafe("giftCards.close", "Close")}
            </Button>
            {!revealed ? (
              <Button type="button" disabled={revealing || !secretReasonValid(revealReason)} onClick={() => void reveal()}>
                {revealing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />}
                {tSafe("giftCards.reveal.confirm", "Show the code")}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* New PIN */}
      <Dialog open={pinOpen} onOpenChange={closePin}>
        <DialogContent className="grid-cols-1">
          <DialogHeader>
            <DialogTitle>{tSafe("giftCards.pin.title", "New PIN for gift card {number}", { number: card.number })}</DialogTitle>
            <DialogDescription>
              {tSafe("giftCards.pin.hintLength", "Type a PIN of 4 to 8 digits, or leave it empty for {length} random digits. The old PIN stops working.", { length: pinLength })}
            </DialogDescription>
          </DialogHeader>
          {newPin ? (
            <div className="grid gap-2 py-2">
              <p className="text-sm text-muted-foreground">{tSafe("giftCards.pin.shownOnce", "The new PIN, shown only this once:")}</p>
              <code className="rounded-lg border p-3 text-center font-mono text-2xl font-semibold tracking-[0.3em]" data-testid="gift-card-new-pin">
                {newPin}
              </code>
            </div>
          ) : (
            <div className="grid gap-1.5 py-2">
              <Label htmlFor="gift-card-pin">
                {tSafe("giftCards.pin.label", "PIN")} <span className="text-muted-foreground">{tSafe("giftCards.optional", "(optional)")}</span>
              </Label>
              <Input
                id="gift-card-pin"
                inputMode="numeric"
                autoComplete="off"
                maxLength={8}
                className="font-mono"
                value={pinDraft}
                aria-invalid={!pinValid}
                onChange={(event) => setPinDraft(event.target.value.replace(/\D/g, "").slice(0, 8))}
              />
              {!pinValid ? <p className="text-xs text-status-danger-ink">{tSafe("giftCards.pin.invalid", "A PIN is 4 to 8 digits")}</p> : null}
              <SecretReasonField id="gift-card-pin-reason" value={pinReason} onChange={setPinReason} className="mt-2" />
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => closePin(false)} disabled={pinSaving}>
              {newPin ? tSafe("giftCards.close", "Close") : tSafe("common.cancel", "Cancel")}
            </Button>
            {!newPin ? (
              <Button type="button" disabled={pinSaving || !pinValid || !secretReasonValid(pinReason)} onClick={() => void submitPin()}>
                {pinSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
                {tSafe("giftCards.pin.confirm", "Set new PIN")}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}

/** Why a code is shown or a PIN set (R3): typed, 3 to 300 characters, kept in the activity log. */
function SecretReasonField({ id, value, onChange, className }: { id: string; value: string; onChange: (next: string) => void; className?: string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <div className={cn("grid gap-1.5", className)}>
      <Label htmlFor={id} required>{tSafe("giftCards.secretReason.label", "Why")}</Label>
      <Input id={id} autoComplete="off" maxLength={GIFT_CARD_SECRET_REASON.max} value={value} onChange={(event) => onChange(event.target.value)} />
      <p className="text-xs text-muted-foreground">
        {tSafe("giftCards.secretReason.hint", "At least {min} characters. Kept in the activity log with your name.", { min: GIFT_CARD_SECRET_REASON.min })}
      </p>
    </div>
  );
}

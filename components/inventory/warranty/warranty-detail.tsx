"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ChevronDown } from "@/components/icons/i/chevron-down";
import { Loader2 } from "@/components/icons/i/loader-2";
import { MessageSquarePlus } from "@/components/icons/i/message-square-plus";
import { Printer } from "@/components/icons/i/printer";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { FactList } from "@/components/common/fact-list";
import type { HeaderMoreItem, HeaderSecondary } from "@/components/common/header-actions";
import { IconTile } from "@/components/common/icon-tile";
import { PageShell } from "@/components/common/page-shell";
import { RecordHeader } from "@/components/common/record-header";
import { RecordLayout } from "@/components/common/record-layout";
import { StatusTimeline, type StatusTimelineEntry } from "@/components/patterns/status-timeline";
import { statusOf } from "@/lib/status-registry";
import { Notice } from "@/components/purchasing/purchasing-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import type { WarrantyClaim } from "@/lib/warranty/page-data";
import { ClaimStatusBadge, useClaimStatusLabel, useFaultyLabel, WarrantyBadge, type ClaimStatus } from "./warranty-ui";

type Step = "with_supplier" | "repaired" | "rejected" | "returned";
/** The steps that can be a claim's Primary, in the order a claim takes them. */
const NEXT_STEPS = ["with_supplier", "repaired", "returned"] as const satisfies readonly Step[];
type Dialogs = { kind: "move"; to: Step } | { kind: "replace" } | { kind: "refund" } | { kind: "faulty" } | { kind: "note" } | null;
type Options = { saleReturns: Array<{ saleReturnId: string; number: string; qty: string; returnedAt: string }>; receiptLines: Array<{ goodsReceiptLineId: string; receiptNumber: string; supplierName: string; receivedAt: string; quantity: string }> };

/**
 * posify-cloud (CG-44, D-497): one warranty claim: the unit, its warranty, the
 * fault, every step with its note, and what can be done next: sent to the
 * supplier, repaired, replaced (a new unit out of stock, the faulty one held
 * off sale), refunded through the sale's return, rejected, handed back; the
 * held faulty unit sent back to its supplier, written off or restocked; the
 * slip printed.
 */
export function WarrantyDetail({ claim }: { claim: WarrantyClaim }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const router = useRouter();
  const statusLabel = useClaimStatusLabel();
  const faultyLabel = useFaultyLabel();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [busy, setBusy] = useState(false);
  const [printing, setPrinting] = useState(false);
  const path = { params: { path: { id: claim.id } } };

  const run = async (work: () => Promise<unknown>, success: string) => {
    setBusy(true);
    try {
      await work();
      toast.success(success);
      setDialog(null);
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("inventory.warranty.detail.failed", "The claim was not changed")));
    } finally {
      setBusy(false);
    }
  };

  const print = async () => {
    setPrinting(true);
    try {
      // BT port wave 4: no PDF worker in Posify; the browser prints the claim page.
      window.print();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("inventory.warranty.detail.printFailed", "The slip was not printed")));
    } finally {
      setPrinting(false);
    }
  };

  // The verbs of the dialogs and buttons (a step reads as what to do, not as what happened).
  const stepLabel: Record<Step, string> = {
    with_supplier: tSafe("inventory.warranty.actions.sendToSupplier", "Send to supplier"),
    repaired: tSafe("inventory.warranty.actions.repaired", "Repaired"),
    rejected: tSafe("inventory.warranty.actions.reject", "Reject"),
    returned: tSafe("inventory.warranty.actions.handBack", "Hand back to customer"),
  };

  // P-A-6: the one Primary is the next step for this status; the ways to close the claim sit behind "Close as…"; print and
  // note are in the ⋯ menu.
  const moves = claim.can.move as readonly string[];
  // The next step is the first of these the claim may take (WARRANTY_TRANSITIONS: received -> supplier, with the supplier
  // -> repaired, repaired or rejected -> hand back). A closed claim has none, so it has no Primary.
  const nextStep = NEXT_STEPS.find((step) => moves.includes(step)) ?? null;
  const primary = nextStep ? (
    <Button onClick={() => setDialog({ kind: "move", to: nextStep })} data-testid={`warranty-move-${nextStep}`}>
      {stepLabel[nextStep]}
    </Button>
  ) : undefined;

  const outcomes: Array<{ key: string; label: string; testId: string; open: () => void }> = [
    ...(moves.includes("repaired") && nextStep !== "repaired" ? [{ key: "repaired", label: statusLabel("repaired"), testId: "warranty-move-repaired", open: () => setDialog({ kind: "move", to: "repaired" }) }] : []),
    ...(claim.can.replace ? [{ key: "replaced", label: statusLabel("replaced"), testId: "warranty-replace", open: () => setDialog({ kind: "replace" }) }] : []),
    ...(claim.can.refund ? [{ key: "refunded", label: statusLabel("refunded"), testId: "warranty-refund", open: () => setDialog({ kind: "refund" }) }] : []),
    ...(moves.includes("rejected") ? [{ key: "rejected", label: statusLabel("rejected"), testId: "warranty-move-rejected", open: () => setDialog({ kind: "move", to: "rejected" }) }] : []),
  ];
  const closeAs =
    outcomes.length > 0 ? (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary" data-testid="warranty-close-as">
            {tSafe("inventory.warranty.actions.closeAs", "Close as")}
            <ChevronDown aria-hidden className="ms-1.5 size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {outcomes.map((outcome) => (
            <DropdownMenuItem key={outcome.key} onSelect={outcome.open} data-testid={outcome.testId}>
              {outcome.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null;

  const secondary: HeaderSecondary = [
    closeAs,
    claim.can.faulty ? (
      <Button variant="secondary" onClick={() => setDialog({ kind: "faulty" })} data-testid="warranty-faulty">
        {tSafe("inventory.warranty.actions.faulty", "Faulty unit")}
      </Button>
    ) : null,
  ];

  const more: HeaderMoreItem[] = [
    { key: "print", label: tSafe("inventory.warranty.actions.print", "Print slip"), icon: printing ? <Loader2 className="animate-spin" /> : <Printer />, disabled: printing, onSelect: () => void print() },
    ...(claim.can.note ? [{ key: "note", label: tSafe("inventory.warranty.actions.note", "Add note"), icon: <MessageSquarePlus />, onSelect: () => setDialog({ kind: "note" }) }] : []),
  ];

  const history: StatusTimelineEntry[] = [...claim.events].reverse().map((event) => ({
    id: event.id,
    at: event.at,
    atDisplay: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(event.at)),
    kind: event.toStatus ? ("status" as const) : ("event" as const),
    status: event.toStatus ? statusOf("warrantyClaim", event.toStatus) : undefined,
    text: event.toStatus ? statusLabel(event.toStatus as ClaimStatus) : event.faultyState ? faultyLabel(event.faultyState) : tSafe("inventory.warranty.detail.noteStep", "Note"),
    detail: event.note ?? undefined,
    actor: event.byName ? { name: event.byName } : undefined,
  }));

  return (
    <PageShell width="record" data-testid="warranty-detail">
      <RecordHeader
        thumb={<IconTile icon={<ShieldCheck aria-hidden />} size="lg" />}
        title={claim.number}
        status={<ClaimStatusBadge status={claim.status} />}
        meta={claim.item.variantName ? `${claim.item.name} / ${claim.item.variantName}` : claim.item.name}
        secondary={secondary}
        more={more}
        primary={primary}
      />

      {claim.faultyState === "held" ? (
        <Notice tone="amber" testId="warranty-held">
          {tSafe("inventory.warranty.detail.held", "The faulty unit is held in stock at {branch}, off sale, until it goes back to the supplier, is written off or is restocked.", {
            branch: claim.location.name,
          })}
        </Notice>
      ) : null}

      <RecordLayout
        railLabel={tSafe("inventory.warranty.detail.railLabel", "Claim details")}
        lead={
          <Card>
            <CardHeader>
              <CardTitle>{tSafe("inventory.warranty.fault", "What is wrong")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-body">
              <p className="whitespace-pre-line">{claim.fault}</p>
              {claim.condition ? (
                <div>
                  <p className="text-caption text-ink-3">{tSafe("inventory.warranty.condition", "Condition when taken in")}</p>
                  <p className="whitespace-pre-line">{claim.condition}</p>
                </div>
              ) : null}
              {claim.goodwillNote ? (
                <div>
                  <p className="text-caption text-ink-3">{tSafe("inventory.warranty.detail.goodwill", "Goodwill")}</p>
                  <p className="whitespace-pre-line">{claim.goodwillNote}</p>
                </div>
              ) : null}
            </CardContent>
          </Card>
        }
        rail={
          <FactList
            title={tSafe("inventory.warranty.detail.unit", "The unit")}
            facts={[
              { key: "branch", label: tSafe("reports.columns.branch", "Branch"), value: claim.location.name },
              { key: "customer", label: tSafe("reports.columns.customer", "Customer"), value: [claim.customer.name, claim.customer.phone].filter(Boolean).join(" · ") },
              {
                key: "sale",
                label: tSafe("reports.columns.sale", "Sale"),
                value: claim.sale ? (
                  <Link href={`/sales/${claim.sale.id}`} className="font-mono underline-offset-4 hover:underline">
                    {claim.sale.number}
                  </Link>
                ) : (
                  tSafe("inventory.warranty.detail.noSale", "No sale on record")
                ),
              },
              { key: "serial", label: tSafe("reports.columns.serial", "Serial number"), value: claim.serial },
              {
                key: "warranty",
                label: tSafe("reports.columns.inWarranty", "Warranty"),
                value: (
                  <span className="inline-flex flex-wrap items-center justify-end gap-2">
                    <WarrantyBadge inWarranty={claim.inWarranty} />
                    {claim.warrantyUntil ? <span className="text-caption text-ink-3">{tSafe("inventory.warranty.until", "until {day}", { day: claim.warrantyUntil })}</span> : null}
                  </span>
                ),
              },
              { key: "supplier", label: tSafe("reports.columns.supplier", "Supplier"), value: claim.supplier?.name },
              { key: "replacement", label: tSafe("inventory.warranty.detail.replacement", "Replacement unit"), value: claim.replacementSerial },
              { key: "faulty", label: tSafe("reports.columns.faultyUnit", "Faulty unit"), value: claim.faultyState ? faultyLabel(claim.faultyState) : null },
              {
                key: "return",
                label: tSafe("inventory.warranty.detail.supplierReturn", "Supplier return"),
                value: claim.purchaseReturnId ? (
                  <Link href={`/purchases/returns/${claim.purchaseReturnId}`} className="underline-offset-4 hover:underline">
                    {tSafe("inventory.warranty.detail.open", "Open")}
                  </Link>
                ) : null,
              },
            ]}
          />
        }
      >
        <div data-testid="warranty-events">
          <StatusTimeline variant="list" entries={history} title={tSafe("inventory.warranty.detail.steps", "Steps")} />
        </div>
      </RecordLayout>

      {dialog?.kind === "move" ? (
        <NoteDialog
          title={stepLabel[dialog.to]}
          required={dialog.to === "rejected"}
          busy={busy}
          onClose={() => setDialog(null)}
          onSave={(note) => void run(() => native(api.POST("/api/v1/inventory/warranty-claims/{id}/move", { ...path, body: { to: dialog.to, note } })), tSafe("inventory.warranty.detail.moved", "Claim updated"))}
        />
      ) : null}
      {dialog?.kind === "note" ? (
        <NoteDialog
          title={tSafe("inventory.warranty.actions.note", "Add note")}
          required
          busy={busy}
          onClose={() => setDialog(null)}
          onSave={(note) => void run(() => native(api.POST("/api/v1/inventory/warranty-claims/{id}/note", { ...path, body: { note: note ?? "" } })), tSafe("inventory.warranty.detail.noted", "Note added"))}
        />
      ) : null}
      {dialog?.kind === "replace" ? (
        <ReplaceDialog
          claim={claim}
          busy={busy}
          onClose={() => setDialog(null)}
          onSave={(body) => void run(() => native(api.POST("/api/v1/inventory/warranty-claims/{id}/replace", { ...path, body })), tSafe("inventory.warranty.detail.replaced", "Replaced: the faulty unit is held"))}
        />
      ) : null}
      {dialog?.kind === "refund" || dialog?.kind === "faulty" ? (
        <OptionsDialog
          kind={dialog.kind}
          claim={claim}
          busy={busy}
          onClose={() => setDialog(null)}
          onRefund={(body) => void run(() => native(api.POST("/api/v1/inventory/warranty-claims/{id}/refund", { ...path, body })), tSafe("inventory.warranty.detail.refunded", "Marked refunded"))}
          onFaulty={(body) => void run(() => native(api.POST("/api/v1/inventory/warranty-claims/{id}/faulty", { ...path, body })), tSafe("inventory.warranty.detail.faultyDone", "The faulty unit is dealt with"))}
        />
      ) : null}
    </PageShell>
  );
}

function NoteDialog({ title, required, busy, onClose, onSave }: { title: string; required?: boolean; busy: boolean; onClose: () => void; onSave: (note: string | null) => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [note, setNote] = useState("");
  return (
    <Dialog open onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{required ? tSafe("inventory.warranty.detail.noteRequired", "Say why: it is kept with the claim.") : tSafe("inventory.warranty.detail.noteOptional", "A note, kept with the claim (optional).")}</DialogDescription>
        </DialogHeader>
        <Textarea value={note} maxLength={1000} onChange={(event) => setNote(event.target.value)} data-testid="warranty-note" />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button disabled={busy || (required && !note.trim())} onClick={() => onSave(note.trim() || null)} data-testid="warranty-note-save">
            {busy ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("common.save", "Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReplaceDialog({ claim, busy, onClose, onSave }: { claim: WarrantyClaim; busy: boolean; onClose: () => void; onSave: (body: { replacementSerial: string | null; note: string | null; goodwillNote: string | null }) => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [serial, setSerial] = useState("");
  const [note, setNote] = useState("");
  const [goodwill, setGoodwill] = useState("");
  const needsSerial = Boolean(claim.serial);
  return (
    <Dialog open onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent data-testid="warranty-replace-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("inventory.warranty.actions.replace", "Replace")}</DialogTitle>
          <DialogDescription>{tSafe("inventory.warranty.detail.replaceHint", "A new unit leaves stock at {branch}; the faulty one comes in and is held off sale.", { branch: claim.location.name })}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {needsSerial ? (
            <div className="space-y-1.5">
              <Label>{tSafe("inventory.warranty.detail.newSerial", "Serial number of the unit given")}</Label>
              <Input value={serial} onChange={(event) => setSerial(event.target.value)} />
            </div>
          ) : null}
          {!claim.inWarranty ? (
            <div className="space-y-1.5">
              <Label>{tSafe("inventory.warranty.detail.goodwillReason", "Goodwill: why, out of warranty")}</Label>
              <Input value={goodwill} maxLength={500} onChange={(event) => setGoodwill(event.target.value)} />
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label>{tSafe("inventory.warranty.detail.noteLabel", "Note")}</Label>
            <Textarea value={note} maxLength={1000} onChange={(event) => setNote(event.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button
            disabled={busy || (needsSerial && !serial.trim()) || (!claim.inWarranty && !goodwill.trim())}
            onClick={() => onSave({ replacementSerial: serial.trim() || null, note: note.trim() || null, goodwillNote: goodwill.trim() || null })}
          >
            {busy ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("inventory.warranty.actions.replace", "Replace")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function OptionsDialog({
  kind,
  claim,
  busy,
  onClose,
  onRefund,
  onFaulty,
}: {
  kind: "refund" | "faulty";
  claim: WarrantyClaim;
  busy: boolean;
  onClose: () => void;
  onRefund: (body: { saleReturnId: string; note: string | null; goodwillNote: string | null }) => void;
  onFaulty: (body: { outcome: "to_supplier" | "written_off" | "restocked"; goodsReceiptLineId: string | null; note: string | null }) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [options, setOptions] = useState<Options | null>(null);
  const [choice, setChoice] = useState<string>("");
  const [outcome, setOutcome] = useState<"to_supplier" | "written_off" | "restocked">("restocked");
  const [note, setNote] = useState("");
  const [goodwill, setGoodwill] = useState("");
  useEffect(() => {
    let cancelled = false;
    native(api.GET("/api/v1/inventory/warranty-claims/{id}/options", { params: { path: { id: claim.id } } }))
      .then((answer) => {
        if (!cancelled) setOptions(answer as Options);
      })
      .catch(() => {
        if (!cancelled) setOptions({ saleReturns: [], receiptLines: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [claim.id]);
  const ready = kind === "refund" ? Boolean(choice) && (claim.inWarranty || Boolean(goodwill.trim())) : outcome !== "to_supplier" || Boolean(choice);
  return (
    <Dialog open onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent data-testid={`warranty-${kind}-dialog`}>
        <DialogHeader>
          <DialogTitle>{kind === "refund" ? tSafe("inventory.warranty.actions.refund", "Refunded") : tSafe("inventory.warranty.actions.faulty", "Faulty unit")}</DialogTitle>
          <DialogDescription>
            {kind === "refund"
              ? tSafe("inventory.warranty.detail.refundHint", "The refund goes through the sale's return: take the item back on the sale, then name the return here.")
              : tSafe("inventory.warranty.detail.faultyHint", "Send it back to the supplier on the receipt it came on, write it off, or put it back on sale once repaired.")}
          </DialogDescription>
        </DialogHeader>
        {!options ? (
          <div className="flex justify-center py-6">
            <Loader2 className="h-5 w-5 animate-spin text-ink-3" />
          </div>
        ) : kind === "refund" ? (
          <div className="space-y-3">
            {options.saleReturns.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {tSafe("inventory.warranty.detail.noReturns", "No return takes this item back yet.")}{" "}
                {claim.sale ? (
                  <Link href={`/sales/${claim.sale.id}`} className="underline">
                    {tSafe("inventory.warranty.detail.openSale", "Open the sale")}
                  </Link>
                ) : null}
              </p>
            ) : (
              <Select value={choice} onValueChange={setChoice}>
                <SelectTrigger aria-label={tSafe("inventory.warranty.detail.return", "Return")}>
                  <SelectValue placeholder={tSafe("inventory.warranty.detail.chooseReturn", "Choose the return")} />
                </SelectTrigger>
                <SelectContent>
                  {options.saleReturns.map((entry) => (
                    <SelectItem key={entry.saleReturnId} value={entry.saleReturnId}>
                      {entry.number} · {entry.qty}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {!claim.inWarranty ? <Input value={goodwill} placeholder={tSafe("inventory.warranty.detail.goodwillReason", "Goodwill: why, out of warranty")} onChange={(event) => setGoodwill(event.target.value)} /> : null}
          </div>
        ) : (
          <div className="space-y-3">
            <Select value={outcome} onValueChange={(value) => setOutcome(value as typeof outcome)}>
              <SelectTrigger aria-label={tSafe("reports.columns.faultyUnit", "Faulty unit")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="restocked">{tSafe("inventory.warranty.detail.restock", "Repaired: back on sale")}</SelectItem>
                <SelectItem value="written_off">{tSafe("inventory.warranty.detail.writeOff", "Write it off (damaged)")}</SelectItem>
                <SelectItem value="to_supplier">{tSafe("inventory.warranty.detail.toSupplier", "Back to the supplier (a purchase return)")}</SelectItem>
              </SelectContent>
            </Select>
            {outcome === "to_supplier" ? (
              options.receiptLines.length === 0 ? (
                <p className="text-sm text-muted-foreground">{tSafe("inventory.warranty.detail.noReceipts", "No receipt brought this item to this branch.")}</p>
              ) : (
                <Select value={choice} onValueChange={setChoice}>
                  <SelectTrigger aria-label={tSafe("inventory.warranty.detail.receipt", "Receipt")}>
                    <SelectValue placeholder={tSafe("inventory.warranty.detail.chooseReceipt", "Choose the receipt it came on")} />
                  </SelectTrigger>
                  <SelectContent>
                    {options.receiptLines.map((entry) => (
                      <SelectItem key={entry.goodsReceiptLineId} value={entry.goodsReceiptLineId}>
                        {entry.receiptNumber} · {entry.supplierName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )
            ) : null}
          </div>
        )}
        <Textarea value={note} maxLength={1000} placeholder={tSafe("inventory.warranty.detail.noteLabel", "Note")} onChange={(event) => setNote(event.target.value)} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button
            disabled={busy || !options || !ready}
            onClick={() =>
              kind === "refund"
                ? onRefund({ saleReturnId: choice, note: note.trim() || null, goodwillNote: goodwill.trim() || null })
                : onFaulty({ outcome, goodsReceiptLineId: outcome === "to_supplier" ? choice : null, note: note.trim() || null })
            }
          >
            {busy ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("common.save", "Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

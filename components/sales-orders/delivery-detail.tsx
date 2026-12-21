"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale } from "next-intl";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Printer } from "@/components/icons/i/printer";
import { Truck } from "@/components/icons/i/truck";
import Link from "@/components/language/link";
import { PageShell } from "@/components/common/page-shell";
import { RecordHeader } from "@/components/common/record-header";
import { IconTile } from "@/components/common/icon-tile";
import { Button } from "@/components/restaurant/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/restaurant/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { uploadFile } from "@/lib/media-upload/direct-upload";
import { AttachmentStrip, type AttachmentItem } from "@/components/patterns/attachment-strip";
import { SignaturePad, type SignatureValue } from "@/components/patterns/signature-pad";
import { StatusTimeline, type StatusTimelineEntry } from "@/components/patterns/status-timeline";
import { dayText, qtyText, so, type DeliveryRow, type HistoryEntry } from "./so-api";
import { useSoText } from "./so-text";
import { DeliveryStatusMark } from "./status";
import { DeliveryVehicleCard } from "@/components/hardware/vehicles-page"; // posify-cloud (BT Lane H Hardware, D-776)

export interface DeliveryDetail extends DeliveryRow {
  note: string | null;
  receivedBy: string | null;
  signature: string | null;
  proofFiles: Array<{ name: string; url: string }>;
  proofNote: string | null;
  customerId: string;
  lines: Array<{ id: string; orderLineId: string; name: string; sku: string | null; qty: string; bin: string | null }>;
  actions: string[];
  history: HistoryEntry[];
  deliverTo: string | null;
  customerPo: string | null;
  businessName: string;
  stillToCome: Array<{ name: string; qty: string }>;
}

/**
 * CG3 W3-T9 (COM-SO5, A2 without a strip): follow one delivery to the door and keep its proof. The Primary follows the
 * state: Mark on the way / Hand over (ready), Mark delivered (on the way). Cancel is only for a delivery that has not left.
 */
export function DeliveryDetailView({ id, canDeliver }: { id: string; canDeliver: boolean }) {
  const st = useSoText();
  const locale = useLocale();
  const [delivery, setDelivery] = useState<DeliveryDetail | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error" | "missing">("loading");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<null | "deliver" | "cancel">(null);

  const load = useCallback(async () => {
    try {
      setDelivery(await so<DeliveryDetail>(`/api/v1/deliveries/${id}`));
      setState("ready");
    } catch (failure) {
      setMessage(describeApiError(failure, ""));
      setState((failure as { status?: number }).status === 404 ? "missing" : "error");
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  const history = useMemo<StatusTimelineEntry[]>(() => {
    if (!delivery) return [];
    const words: Record<string, string> = {
      created: st("dhistory.created", "Delivery created"),
      on_the_way: st("dhistory.onTheWay", "Stock moved · on the way"),
      handed_over: st("dhistory.handedOver", "Stock moved · handed over"),
      delivered: st("dhistory.delivered", "Delivered"),
      cancelled: st("dhistory.cancelled", "Cancelled"),
    };
    return [...delivery.history].reverse().map((entry, index) => ({
      id: `${entry.at}-${index}`,
      at: entry.at,
      atDisplay: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(entry.at)),
      kind: "event" as const,
      text: `${words[entry.type] ?? entry.type}${typeof entry.units === "number" ? ` · ${st("detail.unitsFrom", "{n} units", { n: qtyText(entry.units) })}` : ""}`,
    }));
  }, [delivery, st, locale]);

  if (state === "loading") return <PageShell width="record" aria-busy="true"><Skeleton className="h-16 w-full" /></PageShell>;
  if (state !== "ready" || !delivery) {
    return (
      <div className="mx-auto w-full max-w-[720px] py-12 text-center">
        <p className="text-title-3 text-ink">{state === "missing" ? st("delivery.notFound", "This delivery was not found") : message || st("common.loadFailed", "This did not load.")}</p>
      </div>
    );
  }

  const has = (action: string) => delivery.actions.includes(action);
  const methodWord = { pickup: st("delivery.pickup", "Pickup"), own: st("delivery.own", "Our delivery"), courier: st("delivery.courier", "Courier") }[delivery.method];

  const dispatch = async () => {
    setBusy(true);
    try {
      await so(`/api/v1/deliveries/${delivery.id}/dispatch`, { method: "POST", body: {} });
      toast.success(delivery.method === "pickup" ? st("delivery.handedOverToast", "Handed over") : st("delivery.onTheWayToast", "On the way"));
      await load();
    } catch (failure) {
      toast.error(describeApiError(failure, st("detail.actionFailed", "That did not work.")));
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => {
    setBusy(true);
    try {
      await so(`/api/v1/deliveries/${delivery.id}/cancel`, { method: "POST", body: {} });
      setConfirm(null);
      await load();
    } catch (failure) {
      toast.error(describeApiError(failure, st("detail.actionFailed", "That did not work.")));
    } finally {
      setBusy(false);
    }
  };

  const primary = !canDeliver ? undefined : has("dispatch") ? (
    <Button loading={busy} onClick={() => void dispatch()}>{st("delivery.markOnTheWay", "Mark on the way")}</Button>
  ) : has("handOver") ? (
    <Button loading={busy} onClick={() => void dispatch()}>{st("delivery.handOver", "Hand over")}</Button>
  ) : has("markDelivered") ? (
    <Button onClick={() => setConfirm("deliver")}>{st("delivery.markDelivered", "Mark delivered")}</Button>
  ) : undefined;

  const stepsList: Array<{ id: string; label: string; state: "done" | "current" | "later" }> = (() => {
    const order = ["ready", "on_the_way", "delivered"] as const;
    const at = delivery.status === "cancelled" ? -1 : order.indexOf(delivery.status as (typeof order)[number]);
    const labels = { ready: st("status.ready", "Ready"), on_the_way: st("status.onTheWay", "On the way"), delivered: st("status.delivered", "Delivered") };
    return order.map((key, index) => ({ id: key, label: labels[key], state: index < at ? "done" : index === at ? (key === "delivered" ? "done" : "current") : "later" }));
  })();

  return (
    <PageShell width="record" data-testid="delivery-detail">
      <RecordHeader
        title={<span className="font-mono">{delivery.number}</span>}
        thumb={<IconTile icon={<Truck aria-hidden />} size="lg" />}
        status={<DeliveryStatusMark status={delivery.status} look="pill" />}
        meta={`${delivery.orderNumber} · ${delivery.customerName} · ${st("delivery.fromPlace", "from {place}", { place: delivery.fromName })} · ${methodWord}${delivery.driverName ? ` · ${delivery.driverName}` : ""}`}
        actions={
          <Button variant="secondary" asChild>
            <Link href={`/sales/orders/deliveries/${delivery.id}/print`}>
              <Printer aria-hidden className="size-4" />
              {st("delivery.printNote", "Print delivery note")}
            </Link>
          </Button>
        }
        more={
          has("cancel") && canDeliver ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="secondary" size="icon" aria-label={st("detail.more", "More actions")}>
                  <MoreHorizontal aria-hidden className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setConfirm("cancel")}>{st("delivery.cancel", "Cancel delivery")}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : undefined
        }
        primary={primary}
      />

      <ol className="flex flex-col gap-3 sm:flex-row" aria-label={st("delivery.progress", "Progress")}>
        {stepsList.map((entry) => (
          <li key={entry.id} aria-current={entry.state === "current" ? "step" : undefined} className={`flex flex-1 items-center gap-2 rounded-control border px-3 py-2 text-small ${entry.state === "later" ? "border-border text-ink-3" : entry.state === "current" ? "border-action bg-action-soft text-action-ink" : "border-status-success-line bg-status-success-soft text-status-success-ink"}`}>
            <span className="font-medium">{entry.label}</span>
          </li>
        ))}
      </ol>

      {/* posify-cloud (BT Lane H Hardware, D-776): the delivery's vehicle and driver (Settings → Inventory "Delivery vehicles"). */}
      <DeliveryVehicleCard deliveryId={delivery.id} canAssign={canDeliver} />

      <section className="rounded-card border border-border bg-card p-5 shadow-card" aria-labelledby="dd-lines">
        <h2 id="dd-lines" className="mb-3 text-title-3 text-ink">{st("delivery.lines", "Lines")}</h2>
        <ul className="divide-y divide-border">
          {delivery.lines.map((line) => (
            <li key={line.id} className="flex items-baseline justify-between gap-3 py-2">
              <span>
                <span className="font-medium">{line.name}</span>
                {line.bin ? <span className="ms-2 font-mono text-caption text-ink-3">{line.bin}</span> : null}
              </span>
              <span className="tabular-nums">{qtyText(line.qty)}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-card border border-border bg-card p-5 shadow-card" aria-labelledby="dd-proof">
        <h2 id="dd-proof" className="mb-3 text-title-3 text-ink">{st("delivery.proof", "Proof")}</h2>
        {delivery.status === "delivered" && (delivery.receivedBy || delivery.signature || delivery.proofFiles.length > 0) ? (
          <div className="flex flex-col gap-3">
            {delivery.receivedBy ? <p className="text-body">{st("delivery.receivedBy", "Received by")}: <span className="font-medium">{delivery.receivedBy}</span></p> : null}
            {delivery.signature ? <img src={delivery.signature} alt={st("delivery.signatureAlt", "Signature of {name}", { name: delivery.receivedBy ?? "" })} className="h-24 w-auto max-w-full rounded-control border border-border bg-card p-2" /> : null}
            {delivery.proofFiles.length > 0 ? (
              <AttachmentStrip
                items={delivery.proofFiles.map((file, index): AttachmentItem => ({ id: `${index}`, kind: "image", url: file.url, thumbUrl: file.url, name: file.name, size: 0 }))}
                onAdd={() => undefined}
                onRemove={() => undefined}
                readOnly
              />
            ) : null}
            {delivery.proofNote ? <p className="text-small text-ink-2">{delivery.proofNote}</p> : null}
          </div>
        ) : (
          <p className="text-body text-ink-3">{delivery.status === "delivered" ? st("delivery.noProof", "No proof recorded") : st("delivery.proofLater", "Proof is taken when the delivery is marked delivered.")}</p>
        )}
      </section>

      <StatusTimeline variant="list" entries={history} title={st("delivery.history", "History")} />
      <p className="text-caption text-ink-3">{delivery.deliveryOn ? st("delivery.plannedFor", "Planned for {date}", { date: dayText(delivery.deliveryOn, locale) }) : ""}</p>

      <ConfirmDelivery open={confirm === "deliver"} onOpenChange={(open) => !open && setConfirm(null)} deliveryId={delivery.id} number={delivery.number} onDone={() => { setConfirm(null); void load(); }} />

      <Dialog open={confirm === "cancel"} onOpenChange={(open) => !open && setConfirm(null)}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>{st("delivery.cancelTitle", "Cancel {number}?", { number: delivery.number })}</DialogTitle>
            <DialogDescription>{st("delivery.cancelBody", "{n} units go back to the order to deliver later.", { n: qtyText(delivery.units) })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="quiet" onClick={() => setConfirm(null)}>{st("common.cancel", "Cancel")}</Button>
            <Button variant="destructive" loading={busy} onClick={() => void cancel()}>{st("delivery.cancel", "Cancel delivery")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}

/** The confirm-delivery dialog (COM-SO5): who received it (required), the signature, photos, a note. */
function ConfirmDelivery({ open, onOpenChange, deliveryId, number, onDone }: { open: boolean; onOpenChange: (open: boolean) => void; deliveryId: string; number: string; onDone: () => void }) {
  const st = useSoText();
  const [receivedBy, setReceivedBy] = useState("");
  const [signature, setSignature] = useState<SignatureValue | null>(null);
  const [files, setFiles] = useState<AttachmentItem[]>([]);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const add = async (picked: File[]) => {
    for (const file of picked) {
      const temp: AttachmentItem = { id: `t${Date.now()}${Math.random()}`, kind: "image", url: "", name: file.name, size: file.size, state: "uploading", progress: 0 };
      setFiles((current) => [...current, temp]);
      try {
        const stored = await uploadFile(file, { onProgress: (percent) => setFiles((current) => current.map((entry) => (entry.id === temp.id ? { ...entry, progress: percent / 100 } : entry))) });
        setFiles((current) => current.map((entry) => (entry.id === temp.id ? { ...entry, id: stored._id, url: stored.url, thumbUrl: stored.url, state: undefined } : entry)));
      } catch {
        setFiles((current) => current.map((entry) => (entry.id === temp.id ? { ...entry, state: "failed" } : entry)));
      }
    }
  };

  const submit = async () => {
    if (!receivedBy.trim()) return setError(st("delivery.receiverRequired", "Enter who received the goods"));
    setSaving(true);
    setError(null);
    try {
      await so(`/api/v1/deliveries/${deliveryId}/mark-delivered`, {
        method: "POST",
        body: { receivedBy: receivedBy.trim(), signature: signature?.png || null, files: files.filter((file) => !file.state).map((file) => ({ name: file.name, url: file.url })), note: note.trim() || null },
      });
      toast.success(st("delivery.deliveredToast", "Delivery {number} confirmed", { number }));
      onDone();
    } catch (failure) {
      setError(describeApiError(failure, st("detail.actionFailed", "That did not work.")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{st("delivery.confirmTitle", "Confirm delivery")}</DialogTitle>
          <DialogDescription>{number}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          {error ? <p role="alert" className="text-small text-status-danger-ink">{error}</p> : null}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="dn-received" required>{st("delivery.receivedBy", "Received by")}</Label>
            <Input id="dn-received" value={receivedBy} onChange={(event) => setReceivedBy(event.target.value)} maxLength={200} />
          </div>
          <SignaturePad label={st("delivery.signature", "Signature")} value={signature} onChange={setSignature} signerName={receivedBy} />
          <AttachmentStrip label={st("delivery.photos", "Photos")} help={st("delivery.photosHelp", "Optional")} items={files} onAdd={(picked) => void add(picked)} onRemove={(removeId) => setFiles((current) => current.filter((file) => file.id !== removeId))} maxFiles={6} camera />
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="dn-proof-note">{st("sheet.note", "Note")}</Label>
            <Textarea id="dn-proof-note" rows={2} value={note} maxLength={1000} onChange={(event) => setNote(event.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="quiet" onClick={() => onOpenChange(false)}>{st("common.cancel", "Cancel")}</Button>
          <Button loading={saving} onClick={() => void submit()}>{st("delivery.confirmDelivery", "Confirm delivery")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

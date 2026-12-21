"use client";

import { useEffect, useState } from "react";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button, PlainButton } from "@/components/restaurant/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/restaurant/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { QuantityStepper } from "@/components/patterns/quantity-stepper";
import { newRequestKey, num, qtyText, so } from "./so-api";
import { useSoText } from "./so-text";

interface Options {
  fromLocationId: string;
  warehouses: Array<{ id: string; name: string; kind: string }>;
  lines: Array<{ orderLineId: string; productId: string; variantId: string | null; name: string; sku: string | null; left: string; available: string; bin: string | null }>;
}

/**
 * CG3 W3-T9 (COM-SO4): choose what leaves now and from where; the rest waits. Sheet 640. The default per line is the
 * smaller of what is left and what is here; above what is here is refused ("Only 6 here") unless the member may sell
 * below zero (the server decides; the stepper stops at what is here for everyone else).
 */
export function DeliverySheet({
  orderId,
  orderNumber,
  open,
  onOpenChange,
  mayOversell,
  onCreated,
}: {
  orderId: string;
  orderNumber: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mayOversell: boolean;
  onCreated: (delivery: { id: string; number: string }) => void;
}) {
  const st = useSoText();
  const [options, setOptions] = useState<Options | null>(null);
  const [drivers, setDrivers] = useState<Array<{ id: string; name: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [from, setFrom] = useState("");
  const [qty, setQty] = useState<Record<string, number>>({});
  const [backorderRest, setBackorderRest] = useState(true);
  const [method, setMethod] = useState<"pickup" | "own" | "courier">("pickup");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [driverId, setDriverId] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [key, setKey] = useState(newRequestKey);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setError(null);
    so<{ reps: Array<{ id: string; name: string }> }>("/api/v1/sales-orders-form").then((form) => live && setDrivers(form.reps)).catch(() => undefined);
    so<Options>(`/api/v1/sales-orders/${orderId}/delivery-options`)
      .then((data) => {
        if (!live) return;
        setOptions(data);
        setFrom(data.fromLocationId);
        setQty(Object.fromEntries(data.lines.map((line) => [line.orderLineId, Math.min(num(line.left), num(line.available))])));
        setKey(newRequestKey());
      })
      .catch((failure) => live && setError(describeApiError(failure, st("common.loadFailed", "This did not load."))));
    return () => {
      live = false;
    };
  }, [open, orderId, st]);

  const lines = options?.lines ?? [];
  const units = lines.reduce((sum, line) => sum + (qty[line.orderLineId] ?? 0), 0);
  const left = lines.reduce((sum, line) => sum + num(line.left), 0);
  const nothingHere = options !== null && lines.every((line) => num(line.available) <= 0) && !mayOversell;
  const fromName = options?.warehouses.find((place) => place.id === from)?.name ?? "";

  async function submit() {
    if (!options) return;
    setSaving(true);
    setError(null);
    try {
      const made = await so<{ id: string; number: string }>(`/api/v1/sales-orders/${orderId}/deliveries`, {
        method: "POST",
        body: {
          fromLocationId: from,
          lines: lines.filter((line) => (qty[line.orderLineId] ?? 0) > 0).map((line) => ({ orderLineId: line.orderLineId, qty: qty[line.orderLineId] })),
          method,
          deliveryOn: date || null,
          driverId: method === "own" && driverId ? driverId : null,
          note: note.trim() || null,
          backorderRest,
          requestKey: key,
        },
      });
      toast.success(st("sheet.created", "Delivery {number} created", { number: made.number }));
      onCreated(made);
      onOpenChange(false);
    } catch (failure) {
      setError(describeApiError(failure, st("sheet.failed", "The delivery was not created.")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-[640px]" data-testid="delivery-sheet">
        <SheetHeader>
          <SheetTitle className="text-title-2">{st("sheet.title", "New delivery · {number}", { number: orderNumber })}</SheetTitle>
          <SheetDescription>{st("sheet.help", "Choose what leaves now and from where. The rest waits.")}</SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-5 px-4 pb-4">
          {error ? (
            <p role="alert" className="rounded-control border border-status-danger-line bg-status-danger-soft px-3 py-2 text-small text-status-danger-ink">
              {error}
            </p>
          ) : null}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="dn-from">{st("sheet.from", "From")}</Label>
            <NativeSelect id="dn-from" value={from} onChange={(event) => setFrom(event.target.value)}>
              {(options?.warehouses ?? []).map((place) => (
                <option key={place.id} value={place.id}>
                  {place.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          {nothingHere ? <p className="text-small text-ink-2">{st("sheet.nothingHere", "Nothing is in stock at {place}. Choose another warehouse.", { place: fromName })}</p> : null}
          <table className="w-full text-body">
            <thead>
              <tr className="text-start text-caption text-ink-3">
                <th className="py-1 text-start font-medium">{st("sheet.product", "Product")}</th>
                <th className="py-1 text-end font-medium">{st("sheet.left", "Left")}</th>
                <th className="py-1 text-end font-medium">{st("sheet.available", "Available here")}</th>
                <th className="py-1 text-end font-medium">{st("sheet.deliverNow", "Deliver now")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {lines.map((line) => {
                const available = num(line.available);
                const max = mayOversell ? num(line.left) : Math.min(num(line.left), available);
                return (
                  <tr key={line.orderLineId} data-testid="delivery-line">
                    <td className="py-2 pe-2">
                      <div className="font-medium">{line.name}</div>
                      {line.bin ? <div className="font-mono text-caption text-ink-3">{line.bin}</div> : null}
                    </td>
                    <td className="py-2 text-end tabular-nums">{qtyText(line.left)}</td>
                    <td className="py-2 text-end tabular-nums text-ink-2">{qtyText(line.available)}</td>
                    <td className="py-2">
                      <div className="flex flex-col items-end gap-1">
                        <QuantityStepper value={qty[line.orderLineId] ?? 0} min={0} max={max} onChange={(value) => setQty((current) => ({ ...current, [line.orderLineId]: value }))} label={line.name} />
                        {num(line.left) > available && !mayOversell ? <span className="text-caption text-ink-3">{st("sheet.onlyHere", "Only {n} here", { n: qtyText(available) })}</span> : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="flex gap-4 text-small">
            <PlainButton type="button" className="text-action-ink hover:underline" onClick={() => setQty(Object.fromEntries(lines.map((line) => [line.orderLineId, mayOversell ? num(line.left) : Math.min(num(line.left), num(line.available))])))}>
              {st("sheet.deliverAll", "Deliver all available")}
            </PlainButton>
            <PlainButton type="button" className="text-ink-2 hover:underline" onClick={() => setQty(Object.fromEntries(lines.map((line) => [line.orderLineId, 0])))}>
              {st("sheet.clear", "Clear")}
            </PlainButton>
          </div>
          <div className="flex items-start justify-between gap-3">
            <div>
              <Label htmlFor="dn-backorder">{st("sheet.backorderRest", "Back-order the rest")}</Label>
              {!backorderRest ? <p className="text-caption text-ink-3">{st("sheet.restNotDelivered", "The other {n} units will not be delivered.", { n: qtyText(Math.max(0, left - units)) })}</p> : null}
            </div>
            <Switch id="dn-backorder" checked={backorderRest} onCheckedChange={setBackorderRest} />
          </div>
          <fieldset className="flex flex-col gap-1.5">
            <legend className="text-small font-medium text-ink">{st("sheet.method", "Method")}</legend>
            <div role="radiogroup" className="grid grid-cols-3 gap-1 rounded-control border border-border p-1">
              {(["pickup", "own", "courier"] as const).map((entry) => (
                <PlainButton key={entry} type="button" role="radio" aria-checked={method === entry} onClick={() => setMethod(entry)} className={`rounded-sm px-2 py-1.5 text-small font-medium ${method === entry ? "bg-action-soft text-action-ink" : "text-ink-2 hover:bg-muted"}`}>
                  {entry === "pickup" ? st("delivery.pickup", "Pickup") : entry === "own" ? st("delivery.own", "Our delivery") : st("delivery.courier", "Courier")}
                </PlainButton>
              ))}
            </div>
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="dn-date">{st("sheet.date", "Date")}</Label>
              <Input id="dn-date" type="date" value={date} onChange={(event) => setDate(event.target.value)} />
            </div>
            {method === "own" ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="dn-driver">{st("sheet.driver", "Driver")}</Label>
                <NativeSelect id="dn-driver" value={driverId} onChange={(event) => setDriverId(event.target.value)}>
                  <option value="">{st("sheet.noDriver", "Not chosen yet")}</option>
                  {drivers.map((driver) => (
                    <option key={driver.id} value={driver.id}>
                      {driver.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            ) : null}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="dn-note">{st("sheet.note", "Note")}</Label>
            <Textarea id="dn-note" rows={2} value={note} maxLength={1000} onChange={(event) => setNote(event.target.value)} />
          </div>
        </div>
        <SheetFooter className="sticky bottom-0 border-t border-border bg-popover">
          <p className="text-small text-ink-2">{st("sheet.summary", "{n} units from {place} · {back} back-ordered", { n: qtyText(units), place: fromName, back: qtyText(Math.max(0, left - units)) })}</p>
          <div className="flex justify-end gap-3">
            <Button type="button" variant="quiet" onClick={() => onOpenChange(false)}>
              {st("common.cancel", "Cancel")}
            </Button>
            <Button type="button" loading={saving} disabled={saving || units <= 0} onClick={() => void submit()}>
              {st("sheet.create", "Create delivery")}
            </Button>
          </div>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

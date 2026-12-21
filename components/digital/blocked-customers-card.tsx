"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { CustomerPicker, type PickedCustomer } from "@/components/jobs/job-pickers";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { blockCustomer, liftCustomerBlock, listCustomerBlocks, type CustomerBlock } from "./digital-client";
import { ErrorView, LoadingRows } from "./parts";
import { formatWhen, useLoad } from "./use-load";

/** The block as the save sends it (pure): null until a customer is chosen and a reason written. */
export function blockBody(customer: PickedCustomer | null, reason: string): { customerId: string; reason: string } | null {
  const text = reason.trim();
  return customer && text ? { customerId: customer.id, reason: text.slice(0, 300) } : null;
}

/**
 * BT T3 Digital Goods (D-773): Products → Digital goods → Review, "Blocked customers" (a digital goods shop's, `digital.approve`).
 * A blocked customer's sales with digital items are refused at the till (other goods sell as before); an offline sale that comes
 * back for one waits in the queue above. Block with a reason; Allow again closes the block (who, when, the note) and keeps it.
 */
export function BlockedCustomersCard() {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [blocks, reload] = useLoad(() => listCustomerBlocks(), [], tSafe("cg3Dg.errorTitle", "Could not load this"));
  const [adding, setAdding] = useState(false);
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const [reason, setReason] = useState("");
  const [lifting, setLifting] = useState<CustomerBlock | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function add() {
    const body = blockBody(customer, reason);
    if (!body) return;
    setBusy(true);
    try {
      const made = await blockCustomer(body);
      toast.success(tSafe("digitalLimits.blocked", "{name} can no longer buy digital items", { name: made.customerName ?? "" }));
      setAdding(false);
      setCustomer(null);
      setReason("");
      reload();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("digitalLimits.blockFailed", "The customer was not blocked")));
    } finally {
      setBusy(false);
    }
  }

  async function lift() {
    if (!lifting) return;
    setBusy(true);
    try {
      await liftCustomerBlock(lifting.id, note.trim() || null);
      toast.success(tSafe("digitalLimits.lifted", "{name} can buy digital items again", { name: lifting.customerName ?? "" }));
      setLifting(null);
      setNote("");
      reload();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("digitalLimits.liftFailed", "The block was not lifted")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card data-testid="blocked-customers">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div className="space-y-1.5">
          <CardTitle>{tSafe("digitalLimits.blocksTitle", "Blocked customers")}</CardTitle>
          <CardDescription>{tSafe("digitalLimits.blocksHelp", "They cannot buy digital items at the till. Other goods sell as usual.")}</CardDescription>
        </div>
        <Button variant="outline" onClick={() => setAdding(true)} data-testid="block-customer">
          {tSafe("digitalLimits.block", "Block a customer")}
        </Button>
      </CardHeader>
      <CardContent>
        {blocks.state === "loading" ? (
          <LoadingRows rows={2} />
        ) : blocks.state === "error" ? (
          <ErrorView message={blocks.message} onRetry={reload} />
        ) : blocks.data.live.length === 0 ? (
          <p className="text-muted-foreground text-sm">{tSafe("digitalLimits.noBlocks", "No customer is blocked")}</p>
        ) : (
          <ul className="divide-y">
            {blocks.data.live.map((block) => (
              <li key={block.id} className="flex flex-wrap items-center justify-between gap-3 py-3" data-testid="blocked-row">
                <div className="min-w-0 space-y-1">
                  <p className="font-medium">
                    {block.customerName ?? "—"}
                    {block.customerPhone ? <span className="text-muted-foreground font-normal"> · {block.customerPhone}</span> : null}
                  </p>
                  <p className="text-muted-foreground text-sm">
                    {block.reason} · {tSafe("digitalLimits.blockedBy", "{who}, {when}", { who: block.blockedByName ?? "—", when: formatWhen(block.blockedAt, locale) })}
                  </p>
                </div>
                <Button variant="outline" size="sm" onClick={() => setLifting(block)}>
                  {tSafe("digitalLimits.lift", "Allow again")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <Dialog open={adding} onOpenChange={(open) => setAdding(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tSafe("digitalLimits.blockTitle", "Block a customer from digital items")}</DialogTitle>
            <DialogDescription>{tSafe("digitalLimits.blockHelp", "Their sales with digital items are refused at the till. An offline sale that comes back waits for review.")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-2">
              <Label>{tSafe("digitalLimits.customer", "Customer")}</Label>
              <CustomerPicker value={customer} onChange={setCustomer} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="block-reason">{tSafe("digitalLimits.reason", "Why")}</Label>
              <Input id="block-reason" value={reason} maxLength={300} placeholder={tSafe("digitalLimits.reasonHint", "Chargeback on an earlier order")} onChange={(event) => setReason(event.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAdding(false)}>
              {tSafe("cg3Dg.cancel", "Cancel")}
            </Button>
            <Button variant="destructive" disabled={!blockBody(customer, reason) || busy} onClick={() => void add()} data-testid="block-confirm">
              {tSafe("digitalLimits.blockConfirm", "Block")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={lifting !== null} onOpenChange={(open) => (open ? null : setLifting(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tSafe("digitalLimits.liftTitle", "Let {name} buy digital items again?", { name: lifting?.customerName ?? "" })}</DialogTitle>
            <DialogDescription>{tSafe("digitalLimits.liftHelp", "The block is kept in their history with your note.")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="lift-note">{tSafe("digitalLimits.liftNote", "Note (optional)")}</Label>
            <Textarea id="lift-note" value={note} maxLength={300} onChange={(event) => setNote(event.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLifting(null)}>
              {tSafe("cg3Dg.cancel", "Cancel")}
            </Button>
            <Button disabled={busy} onClick={() => void lift()} data-testid="lift-confirm">
              {tSafe("digitalLimits.lift", "Allow again")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

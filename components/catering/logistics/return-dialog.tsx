"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { cPost, fmtQty, num, requestKey, type Allocation } from "./logistics-api";

/**
 * BT Catering C4 (D-808): record what came back of an allocation, in as many parts as it takes: came back whole, damaged,
 * lost. Damaged and lost units leave stock (adjustments) and their cost goes to the event's project; when the customer was
 * at fault a charge can be put on the event's final bill.
 */
export function ReturnDialog({ allocation, onClose, onDone }: { allocation: Allocation; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("catering.c4.logistics.return");
  const [returned, setReturned] = useState(allocation.outstanding);
  const [damaged, setDamaged] = useState("0");
  const [lost, setLost] = useState("0");
  const [atFault, setAtFault] = useState(false);
  const [charge, setCharge] = useState("0");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const key = useMemo(() => requestKey(), []);

  const total = num(returned) + num(damaged) + num(lost);
  const tooMany = total > num(allocation.outstanding) + 1e-9;

  const save = async () => {
    setBusy(true);
    try {
      await cPost(`/logistics/allocations/${allocation.id}/returns`, {
        returnedQty: num(returned),
        damagedQty: num(damaged),
        lostQty: num(lost),
        customerAtFault: atFault,
        charge: atFault ? num(charge) : 0,
        note: note.trim() || null,
        requestKey: key,
      });
      toast.success(t("done"));
      onDone();
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  };

  const name = allocation.variantName ? `${allocation.productName} · ${allocation.variantName}` : allocation.productName;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-w-md" data-testid="catering-return">
        <DialogHeader>
          <DialogTitle>{t("title", { item: name })}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-small">
          <p className="text-ink-3">{t("stillOut", { qty: fmtQty(allocation.outstanding) })}</p>
          <div className="grid grid-cols-3 gap-2">
            <div className="space-y-1">
              <Label>{t("returned")}</Label>
              <Input type="number" min="0" step="any" value={returned} onChange={(event) => setReturned(event.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>{t("damaged")}</Label>
              <Input type="number" min="0" step="any" value={damaged} onChange={(event) => setDamaged(event.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>{t("lost")}</Label>
              <Input type="number" min="0" step="any" value={lost} onChange={(event) => setLost(event.target.value)} />
            </div>
          </div>
          {tooMany ? <p className="text-status-danger-ink">{t("tooMany")}</p> : null}
          {num(damaged) + num(lost) > 0 ? (
            <>
              <label className="flex items-center gap-2">
                <Checkbox checked={atFault} onCheckedChange={setAtFault} />
                <span>{t("atFault")}</span>
              </label>
              {atFault ? (
                <div className="space-y-1">
                  <Label>{t("charge")}</Label>
                  <Input type="number" min="0" step="any" value={charge} onChange={(event) => setCharge(event.target.value)} />
                  <p className="text-ink-3">{t("chargeHint")}</p>
                </div>
              ) : null}
              <p className="text-ink-3">{t("stockHint")}</p>
            </>
          ) : null}
          <div className="space-y-1">
            <Label>{t("note")}</Label>
            <Input value={note} onChange={(event) => setNote(event.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{t("cancel")}</Button>
          <Button disabled={busy || total <= 0 || tooMany} onClick={() => void save()}>
            {t("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { DESK_TENDERS, num, requestKey, type DeskTender, type Folio } from "@/lib/hotel/hotel-api";
import { useDeskTenders } from "@/lib/hotel/use-desk-tenders";
import { issueCreditNote, issueSupplementalInvoice } from "@/lib/hotel/hotel-billing-api";
import type { useDeskDrawer } from "./desk-drawer";

/**
 * HC lane B (D-811, HC-34, Q14): a billed folio corrected, never opened again (the server checks `hotel.bill_corrections`):
 *
 * - a credit note for a wrong or too high charge, against the sale that billed it: the final bill (a hotel charge) or the POS
 *   sale charged to the room; an amount (tax included) given back by the method chosen (cash out of this desk's drawer);
 * - a supplemental invoice for a charge found later (a missed minibar): a sale of its own linked to the final bill, paid now
 *   or put on the payer's account.
 *
 * Both name a reason (the Activity log keeps it); the folio lists them with their documents.
 */

const SUPPLEMENTAL_KINDS = ["extra", "fnb", "damage", "adjustment"] as const;
/** The ways a credit note's money goes back (a Rocket wallet refund is given by hand as Other). */
const REFUND_METHODS = [...DESK_TENDERS.filter((method) => method !== "rocket"), "store_credit"] as const;
type RefundWay = (typeof REFUND_METHODS)[number];
const PAY_METHODS = DESK_TENDERS.filter((method) => method !== "rocket");

type Corrected = Folio & { corrections?: Array<{ id: string; kind: "credit_note" | "supplemental"; originalSaleNumber: string | null; documentNumber: string | null; amount: string; reason: string; at: string }> };

export function FolioCorrections({ folio, drawer, onDone }: { folio: Corrected; drawer: ReturnType<typeof useDeskDrawer>; onDone: () => void }) {
  const t = useTranslations("hotel.corrections");
  const tf = useTranslations("hotel.folio");
  // B3 (posmic POS-096): of these, the shop's switched-on ways, in its currency; store credit stays a way to give back.
  const offered = useDeskTenders();
  const refundMethods = REFUND_METHODS.filter((method) => method === "store_credit" || offered.includes(method));
  const payMethods = PAY_METHODS.filter((method) => offered.includes(method));
  const [busy, setBusy] = useState(false);
  const sales = [
    ...(folio.finalSale ? [{ id: folio.finalSale.id, label: t("finalBill", { number: folio.finalSale.number ?? "" }) }] : []),
    ...folio.lines.filter((line) => line.kind === "room_charge" && line.entry === "charge" && line.sourceSale).map((line) => ({ id: line.sourceSale!.id, label: t("roomChargeSale", { number: line.sourceSale!.number ?? "" }) })),
  ];
  const [credit, setCredit] = useState<{ saleId: string; amount: string; refundMethod: RefundWay; reason: string; key: string }>({ saleId: sales[0]?.id ?? "", amount: "", refundMethod: "cash", reason: "", key: requestKey("cn") });
  const [extra, setExtra] = useState<{ kind: (typeof SUPPLEMENTAL_KINDS)[number]; description: string; quantity: string; unitPrice: string; reason: string; method: DeskTender | "account"; key: string }>({ kind: "extra", description: "", quantity: "1", unitPrice: "", reason: "", method: "cash", key: requestKey("sup") });

  const run = async (work: () => Promise<unknown>, done: string, reset: () => void) => {
    setBusy(true);
    try {
      await work();
      toast.success(done);
      reset();
      onDone();
    } catch (error) {
      toast.error(describeApiError(error, tf("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 border-t pt-3" data-testid="hotel-folio-corrections">
      <h3 className="font-semibold">{t("title")}</h3>
      {folio.corrections?.length ? (
        <ul className="divide-y divide-border">
          {folio.corrections.map((entry) => (
            <li key={entry.id}>
              {t(`kinds.${entry.kind}`)} · {entry.documentNumber ?? ""} · {entry.amount} · {t("against", { number: entry.originalSaleNumber ?? "" })} · {entry.reason}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="space-y-2">
        <h4 className="font-medium">{t("creditTitle")}</h4>
        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect className="w-56" aria-label={t("sale")} value={credit.saleId} onChange={(event) => setCredit({ ...credit, saleId: event.target.value })}>
            {sales.map((sale) => <option key={sale.id} value={sale.id}>{sale.label}</option>)}
          </NativeSelect>
          <Input className="w-32" inputMode="decimal" aria-label={t("amount")} placeholder={t("amount")} value={credit.amount} onChange={(event) => setCredit({ ...credit, amount: event.target.value })} />
          <NativeSelect className="w-40" aria-label={t("refundMethod")} value={credit.refundMethod} onChange={(event) => setCredit({ ...credit, refundMethod: event.target.value as RefundWay })}>
            {refundMethods.map((method) => <option key={method} value={method}>{method === "store_credit" ? t("storeCredit") : tf(`tenders.${method}`)}</option>)}
          </NativeSelect>
          <Input className="w-64" aria-label={t("reason")} placeholder={t("reason")} value={credit.reason} onChange={(event) => setCredit({ ...credit, reason: event.target.value })} />
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || !credit.saleId || !(num(credit.amount) > 0) || !credit.reason.trim()}
            onClick={() =>
              void run(
                () => issueCreditNote(folio.id, { saleId: credit.saleId, amount: credit.amount, reason: credit.reason.trim(), refundMethod: credit.refundMethod, registerSessionId: drawer.drawer?.sessionId ?? null, requestKey: credit.key }),
                t("credited"),
                () => setCredit({ ...credit, amount: "", reason: "", key: requestKey("cn") }),
              )
            }
          >
            {t("credit")}
          </Button>
        </div>
      </div>

      <div className="space-y-2">
        <h4 className="font-medium">{t("supplementalTitle")}</h4>
        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect className="w-36" aria-label={tf("chargeKind")} value={extra.kind} onChange={(event) => setExtra({ ...extra, kind: event.target.value as (typeof SUPPLEMENTAL_KINDS)[number] })}>
            {SUPPLEMENTAL_KINDS.map((kind) => <option key={kind} value={kind}>{tf(`lineKinds.${kind}`)}</option>)}
          </NativeSelect>
          <Input className="w-56" aria-label={tf("description")} placeholder={tf("description")} value={extra.description} onChange={(event) => setExtra({ ...extra, description: event.target.value })} />
          <Input className="w-20" inputMode="decimal" aria-label={tf("quantity")} value={extra.quantity} onChange={(event) => setExtra({ ...extra, quantity: event.target.value })} />
          <Input className="w-28" inputMode="decimal" aria-label={tf("unitPrice")} placeholder={tf("unitPrice")} value={extra.unitPrice} onChange={(event) => setExtra({ ...extra, unitPrice: event.target.value })} />
          <NativeSelect className="w-40" aria-label={tf("method")} value={extra.method} onChange={(event) => setExtra({ ...extra, method: event.target.value as DeskTender | "account" })}>
            {payMethods.map((method) => <option key={method} value={method}>{tf(`tenders.${method}`)}</option>)}
            {folio.payer.customerId ? <option value="account">{t("onAccount")}</option> : null}
          </NativeSelect>
          <Input className="w-64" aria-label={t("reason")} placeholder={t("reason")} value={extra.reason} onChange={(event) => setExtra({ ...extra, reason: event.target.value })} />
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || !extra.description.trim() || !(num(extra.unitPrice) > 0) || !extra.reason.trim()}
            onClick={() =>
              void run(
                () =>
                  issueSupplementalInvoice(folio.id, {
                    lines: [{ kind: extra.kind, description: extra.description.trim(), quantity: extra.quantity || "1", unitPrice: extra.unitPrice }],
                    reason: extra.reason.trim(),
                    ...(extra.method === "account"
                      ? { onAccount: true }
                      : { payMethod: extra.method, registerSessionId: drawer.drawer?.sessionId ?? null, registerId: drawer.drawer?.registerId ?? null }),
                    requestKey: extra.key,
                  }),
                t("supplemented"),
                () => setExtra({ ...extra, description: "", unitPrice: "", reason: "", key: requestKey("sup") }),
              )
            }
          >
            {t("supplemental")}
          </Button>
        </div>
        <p className="text-ink-3">{t("supplementalHint")}</p>
      </div>
    </div>
  );
}

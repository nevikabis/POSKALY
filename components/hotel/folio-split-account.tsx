"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { hPost, num, type Folio } from "@/lib/hotel/hotel-api";

/**
 * BT Wave 3 Lane H6 (D-790): two folio actions beside H2's (folio-dialog.tsx), with `hotel.folio` while the folio is open.
 *
 * - **Split a line**: one picked, open line no sale has billed (not a room charge), part of it moved to the folio chosen in
 *   "Move to" (`POST /folios/:id/lines/:lineId/split`): a split-out line and its two parts, append-only.
 * - **On the company's account**: a company folio with unbilled charges and no money on it is billed as one credit sale to the
 *   company (`POST /folios/:id/on-account`): receivables and the company's dues, within its credit limit; the folio closes.
 */
export function FolioSplitAndAccount({ folio, picked, target, busy, run }: { folio: Folio; picked: readonly string[]; target: string; busy: boolean; run: (work: () => Promise<Folio>, done?: string) => Promise<void> }) {
  const t = useTranslations("hotel.folio.frontOffice");
  const [amount, setAmount] = useState("");
  if (folio.status !== "open") return null;
  const line = picked.length === 1 ? folio.lines.find((entry) => entry.id === picked[0]) : undefined;
  const splittable = line && line.open && line.kind !== "room_charge" && line.billedSaleId === null && num(line.amount) > 0;
  const noMoney = num(folio.totals.paid) === 0 && num(folio.totals.deposits) === 0 && num(folio.totals.billed) === 0;
  const onAccount = folio.kind === "company" && num(folio.totals.unbilled) > 0 && noMoney;
  if (!splittable && !onAccount) return null;
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="hotel-folio-front-office">
      {splittable ? (
        <>
          <Input className="w-32" inputMode="decimal" aria-label={t("splitAmount")} placeholder={t("splitAmount")} value={amount} onChange={(event) => setAmount(event.target.value)} />
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || !target || !(num(amount) > 0) || num(amount) >= num(line.amount)}
            onClick={() =>
              void run(async () => {
                const next = await hPost<Folio>(`/folios/${folio.id}/lines/${line.id}/split`, { toFolioId: target, amount, version: folio.version });
                setAmount("");
                return next;
              }, t("splitDone"))
            }
          >
            {t("split")}
          </Button>
          {!target ? <span className="text-ink-3">{t("splitPickTarget")}</span> : null}
        </>
      ) : null}
      {onAccount ? (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run(() => hPost<Folio>(`/folios/${folio.id}/on-account`, { version: folio.version }), t("onAccountDone"))}>
          {t("onAccount", { amount: folio.totals.unbilled })}
        </Button>
      ) : null}
    </div>
  );
}

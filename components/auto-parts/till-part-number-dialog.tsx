"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import type { TillExtensionContext } from "@/components/pos/till-extensions";
import { Badge } from "@/components/restaurant/ui/badge";
import { Button } from "@/components/restaurant/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { apGet, num } from "@/lib/auto-parts/auto-parts-api";
import { setTillVehicleState } from "@/lib/auto-parts/till-vehicle-store";
import { PartConditionBadge } from "./part-condition";

/**
 * BT HP2 (D-750; 10-auto-parts.md "OEM, aftermarket ও supersession"): the till's Part number dialog. A typed SKU, barcode or
 * OEM/aftermarket/old number (as printed on the box: "04465-KWB-901") answers the part it leads to NOW (an old number
 * walks the supersession chain to its replacement), the chain it came by, and the alternates (OEM ↔ aftermarket), each
 * with its condition, spec line, price and stock at this branch. "Add" puts a part in the sale as a card tap does.
 * Online only: the numbers and chains are not in the offline snapshot.
 */

interface Item {
  id: string;
  name: string;
  sku: string | null;
  price: string;
  status: string;
  stockHere: string | null;
  condition: string | null;
  spec: string;
}

interface Lookup {
  number: string;
  results: Array<{ matched: Item & { via: string; partNumber: { kind: string; number: string; maker: string | null } | null }; chain: Item[]; current: Item; alternates: Item[]; partNumbers: Array<{ id: string; kind: string; number: string; maker: string | null }> }>;
}

export function TillPartNumberDialog(context: TillExtensionContext) {
  const t = useTranslations("autoParts.numbers");
  const [number, setNumber] = useState("");
  const [answer, setAnswer] = useState<Lookup | null>(null);
  const [busy, setBusy] = useState(false);
  const close = () => setTillVehicleState({ dialog: null });

  const find = async () => {
    if (number.trim().length < 2) return;
    setBusy(true);
    try {
      setAnswer(await apGet<Lookup>("/numbers/lookup", { number: number.trim(), locationId: context.branchId }));
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  };

  const add = (item: Item) => {
    if (context.addProductById?.(item.id)) toast.success(t("added", { name: item.name }));
    else toast.error(t("notInCatalogue"));
  };

  const row = (item: Item, tag?: string) => (
    <li key={`${tag ?? ""}${item.id}`} className="flex items-center justify-between gap-2 rounded-control border px-3 py-2 text-small" data-lookup-item={item.id}>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate font-medium">{item.name}</span>
          {tag ? <Badge variant="info">{tag}</Badge> : null}
          <PartConditionBadge condition={item.condition} />
        </div>
        {item.spec ? <span className="block text-ink-2">{item.spec}</span> : null}
        <span className="block text-ink-3">{[item.sku, item.stockHere !== null ? t("inStock", { count: num(item.stockHere) }) : null].filter(Boolean).join(" · ")}</span>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {num(item.price) > 0 ? <span>{context.fp(num(item.price))}</span> : null}
        {item.status !== "archived" ? (
          <Button size="sm" onClick={() => add(item)}>
            {t("add")}
          </Button>
        ) : null}
      </div>
    </li>
  );

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent className="max-w-xl" data-testid="auto-parts-part-number-dialog">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
        </DialogHeader>
        {context.isOffline ? <p className="text-small text-ink-3">{t("offline")}</p> : null}
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void find();
          }}
        >
          <Input autoFocus aria-label={t("number")} placeholder={t("placeholder")} value={number} maxLength={60} onChange={(event) => setNumber(event.target.value)} disabled={context.isOffline} />
          <Button type="submit" disabled={busy || context.isOffline || number.trim().length < 2}>
            {t("find")}
          </Button>
        </form>
        {answer ? (
          answer.results.length === 0 ? (
            <p className="text-small text-ink-3">{t("none", { number: answer.number })}</p>
          ) : (
            <div className="max-h-[420px] space-y-4 overflow-y-auto">
              {answer.results.map((result) => (
                <section key={result.current.id} className="space-y-2" data-lookup-result={result.current.id}>
                  {result.matched.id !== result.current.id ? (
                    <p className="text-small text-ink-2" data-superseded="">
                      {t("replacedBy", { old: result.matched.name, chain: result.chain.map((item) => item.sku ?? item.name).join(" → ") })}
                    </p>
                  ) : null}
                  <ul className="space-y-1">{row(result.current, t("current"))}</ul>
                  {result.alternates.length ? (
                    <>
                      <h4 className="text-small font-semibold">{t("alternates")}</h4>
                      <ul className="space-y-1">{result.alternates.map((item) => row(item))}</ul>
                    </>
                  ) : null}
                  {result.partNumbers.length ? <p className="text-xs text-ink-3">{t("numbers", { list: result.partNumbers.map((each) => (each.maker ? `${each.number} (${each.maker})` : each.number)).join(", ") })}</p> : null}
                </section>
              ))}
            </div>
          )
        ) : null}
        <div className="flex justify-end">
          <Button variant="ghost" onClick={close}>
            {t("close")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

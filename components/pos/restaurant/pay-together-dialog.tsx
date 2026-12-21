"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeRefusal } from "@/lib/api/client";
import { newRequestKey, rstT3Api } from "@/lib/restaurant/rst-t3-client";
import type { TabGroupBill } from "@/lib/restaurant/tab-parts";
import { cn } from "@/lib/utils";

interface OpenTab {
  id: string;
  label: string;
  tableName: string | null;
  subtotal: number;
}

/**
 * rst-t3 (Posmic pay-together-dialog): this tab and other open tabs at the branch paid with one set of ways to pay, one
 * sale each (`POST /api/restaurant/tab-groups/pay`). The tenders are spread over the bills in order.
 */
export function PayTogetherDialog({
  open,
  tabId,
  locationId,
  registerId,
  registerSessionId,
  tenders,
  tenderLabel,
  formatPrice,
  onClose,
  onPaid,
}: {
  open: boolean;
  tabId: string;
  locationId: string;
  registerId: string;
  registerSessionId: string | null;
  tenders: string[];
  tenderLabel: (kind: string) => string;
  formatPrice: (amount: number) => string;
  onClose: () => void;
  onPaid: () => void;
}) {
  const t = useTranslations("restaurant.till.together");
  const [tabs, setTabs] = useState<OpenTab[] | null>(null);
  const [chosen, setChosen] = useState<string[]>([tabId]);
  const [bill, setBill] = useState<TabGroupBill | null>(null);
  const [kind, setKind] = useState(tenders[0] ?? "cash");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setChosen([tabId]);
    setBill(null);
    setProblem(null);
    apiClient
      .get<{ items: OpenTab[] }>("/api/restaurant/tabs", { query: { locationId, limit: 200 } })
      .then((page) => setTabs(page.items))
      .catch((error: unknown) => setProblem(describeRefusal(error, t("loadFailed"))));
  }, [open, tabId, locationId, t]);

  useEffect(() => {
    if (!open || chosen.length < 2) return void setBill(null);
    let live = true;
    rstT3Api
      .groupBill(chosen)
      .then((answer) => live && setBill(answer))
      .catch((error: unknown) => live && setProblem(describeRefusal(error, t("loadFailed"))));
    return () => {
      live = false;
    };
  }, [open, chosen, t]);

  const toggle = (id: string) => setChosen((current) => (id === tabId ? current : current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));

  async function pay() {
    if (!bill || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const answer = await rstT3Api.payGroup(
        { tabIds: chosen, registerId, registerSessionId, tenders: [{ kind: kind as never, amount: bill.total }], clientRequestId: newRequestKey("group") },
        registerId,
      );
      toast.success(t("paid", { count: answer.sales.length, numbers: answer.sales.map((sale) => sale.number).join(", ") }));
      onPaid();
      onClose();
    } catch (error) {
      setProblem(describeRefusal(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (!next && !busy ? onClose() : undefined)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md" data-pay-together="">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        {tabs === null && !problem ? (
          <div className="flex justify-center py-6">
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
          </div>
        ) : null}
        {tabs ? (
          <ul className="divide-y rounded-card border border-border">
            {tabs.map((tab) => (
              <li key={tab.id}>
                <button
                  type="button"
                  className={cn("flex min-h-11 w-full items-center justify-between gap-2 px-3 text-start text-small", chosen.includes(tab.id) && "bg-primary/10")}
                  onClick={() => toggle(tab.id)}
                  data-together-tab={tab.id}
                >
                  <span className="truncate">{tab.tableName ? `${tab.tableName} · ${tab.label}` : tab.label}</span>
                  <span className="tabular-nums">{formatPrice(tab.subtotal)}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex flex-wrap gap-1.5">
          {tenders.map((entry) => (
            <Button key={entry} type="button" size="sm" variant="outline" className={cn(kind === entry && "border-primary bg-primary/10")} onClick={() => setKind(entry)}>
              {tenderLabel(entry)}
            </Button>
          ))}
        </div>
        {problem ? (
          <p role="alert" className="rounded-control border border-status-danger-line bg-status-danger-soft px-3 py-2 text-small text-status-danger-ink">
            {problem}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {t("close")}
          </Button>
          <Button type="button" disabled={!bill || busy} onClick={() => void pay()} data-together-pay="">
            {busy ? <Loader2 className="size-4 animate-spin" /> : null}
            {bill ? t("pay", { amount: formatPrice(bill.total) }) : t("choose")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

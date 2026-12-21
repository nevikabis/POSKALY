"use client";

import * as React from "react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { ArrowLeft } from "@/components/icons/i/arrow-left";
import { Ban } from "@/components/icons/i/ban";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Printer } from "@/components/icons/i/printer";
import { Receipt } from "@/components/icons/i/receipt";
import { Search } from "@/components/icons/i/search";
import { Wallet } from "@/components/icons/i/wallet";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { cn } from "@/lib/utils";
import type { POSSettings, POSTenderDraft, ReceiptPrintPayload } from "@/lib/pos/pos-types";
import type { SaleDetail, SaleRow } from "@/lib/sales/sale-read";
import { newClientRequestId } from "@/lib/pos/offline-receipt";
import { POSTakePaymentDialog } from "@/components/pos/take-payment-dialog";
import { SaleAutoParts } from "@/components/auto-parts/sale-auto-parts";
import { POSReceiptSender } from "@/components/pos/pos-receipt-sender";
import { fetchWithManagerApproval } from "@/components/pos/manager-approval";

interface POSSalesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A receipt number to open at (a sale page's "Return"): searched for, and the sale chosen when it is the one found. */
  initialSearch?: string | null;
  settings: POSSettings;
  registerId: string | null;
  isOffline: boolean;
  sessionRef: { registerSessionId?: string; registerSessionKey?: string };
  /** The open session's id, when the server knows it: a void needs the same one. */
  openSessionId: string | null;
  fp: (amount: number) => string;
  tenderLabel: (method: string) => string;
  /** Build the receipt payload for a sale the way the till prints every receipt. */
  receiptFor: (sale: SaleDetail) => ReceiptPrintPayload;
  onPrint: (receipt: ReceiptPrintPayload) => void;
  /** BT T3 Fashion (posmic D-801): an earlier sale's gift receipt, printed again (Settings → POS "Gift receipts"). Absent: no button. */
  onPrintGift?: (receipt: ReceiptPrintPayload) => void;
  onCashTaken?: () => void;
  /** Extra actions for the selected sale (the return), rendered under the built-in ones. */
  renderSaleActions?: (sale: SaleRow, refresh: () => void) => React.ReactNode;
}

/**
 * Finding a counter sale again (main-app's pos-sales-dialog): by receipt
 * number, provisional number or the customer's phone — to collect a
 * deposit's balance, send or print its receipt, void it (same session) or
 * take items back. Online only: the sales are the server's.
 */
export function POSSalesDialog({ open, onOpenChange, initialSearch = null, settings, registerId, isOffline, sessionRef, openSessionId, fp, tenderLabel, receiptFor, onPrint, onPrintGift, onCashTaken, renderSaleActions }: POSSalesDialogProps) {
  const t = useTranslations("pos.sales");
  const tComplete = useTranslations("pos.complete");
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const { confirm } = useConfirmation();
  const [search, setSearch] = React.useState("");
  const [dueOnly, setDueOnly] = React.useState(false);
  const [sales, setSales] = React.useState<SaleRow[]>([]);
  const [isLoading, setIsLoading] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [detail, setDetail] = React.useState<SaleDetail | null>(null);
  const [collecting, setCollecting] = React.useState(false);
  const [isPaying, setIsPaying] = React.useState(false);
  const [voiding, setVoiding] = React.useState(false);
  const [reloadToken, setReloadToken] = React.useState(0);
  const requestIdRef = React.useRef<string | null>(null);

  const selected = sales.find((sale) => sale.id === selectedId) ?? null;

  // Opened at one sale from its page: its number searched (whichever register sold it), then chosen.
  const linkedFind = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!open || !initialSearch || linkedFind.current === initialSearch) return;
    linkedFind.current = initialSearch;
    setSearch(initialSearch);
  }, [open, initialSearch]);
  React.useEffect(() => {
    if (!initialSearch || search.trim() !== initialSearch || selectedId) return;
    const found = sales.find((sale) => sale.number === initialSearch);
    if (found) setSelectedId(found.id);
  }, [sales, search, initialSearch, selectedId]);

  React.useEffect(() => {
    if (!open || isOffline) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setIsLoading(true);
      const params = new URLSearchParams();
      if (search.trim()) params.set("search", search.trim());
      if (dueOnly) params.set("due", "1");
      // A sale a link names is found whichever register sold it.
      if (registerId && !(initialSearch && search.trim() === initialSearch)) params.set("registerId", registerId);
      fetch(`/api/pos/sales?${params.toString()}`, { signal: controller.signal })
        .then((res) => res.json())
        .then((json) => {
          if (json?.success) setSales(json.data as SaleRow[]);
          else toast.error(json?.message || t("loadFailed"));
        })
        .catch((error) => {
          if ((error as Error)?.name !== "AbortError") toast.error(t("loadFailed"));
        })
        .finally(() => {
          if (!controller.signal.aborted) setIsLoading(false);
        });
    }, search.trim() ? 300 : 0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [open, isOffline, search, dueOnly, registerId, reloadToken, t, initialSearch]);

  // The selected sale's lines and tenders.
  React.useEffect(() => {
    if (!selectedId || isOffline) {
      setDetail(null);
      return;
    }
    const controller = new AbortController();
    fetch(`/api/pos/sales/${encodeURIComponent(selectedId)}`, { signal: controller.signal })
      .then((res) => res.json())
      .then((json) => {
        if (json?.success) setDetail(json.data as SaleDetail);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [selectedId, isOffline, reloadToken]);

  const refresh = React.useCallback(() => setReloadToken((n) => n + 1), []);

  React.useEffect(() => {
    if (!open || collecting) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onOpenChange(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, collecting, onOpenChange]);

  if (!open) return null;

  const collect = async (tenders: POSTenderDraft[]): Promise<boolean> => {
    if (!selected) return false;
    if (!requestIdRef.current) requestIdRef.current = newClientRequestId();
    setIsPaying(true);
    try {
      const res = await fetch(`/api/pos/sales/${encodeURIComponent(selected.id)}/balance`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: requestIdRef.current, tenders, ...sessionRef }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        toast.error(json?.message || t("collectFailed"));
        return false;
      }
      requestIdRef.current = null;
      if (tenders.some((tender) => settings.tenderKinds.find((kind) => kind.kind === tender.kind)?.cash)) onCashTaken?.();
      const paid = json.data as SaleDetail;
      toast.success(paid.due <= 0 ? t("balancePaid") : t("balancePart", { due: fp(paid.due) }));
      setCollecting(false);
      if (settings.printedReceipts) onPrint(receiptFor(paid));
      refresh();
      return true;
    } catch {
      toast.error(t("collectFailed"));
      return false;
    } finally {
      setIsPaying(false);
    }
  };

  const voidSelected = async () => {
    if (!selected) return;
    const confirmed = await confirm({ type: "danger", title: t("voidTitle"), description: t("voidDescription", { number: selected.number }), confirmText: t("void"), confirmVariant: "destructive" });
    if (!confirmed) return;
    setVoiding(true);
    try {
      const payload = { reason: t("voidReason"), ...sessionRef };
      // Roles review 10: without `pos.void`, a manager approves this one void with their PIN.
      const res = await fetchWithManagerApproval(
        (approval) =>
          fetch(`/api/pos/sales/${encodeURIComponent(selected.id)}/void`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(approval ? { ...payload, approval } : payload),
          }),
        { registerId: detail?.registerId ?? registerId },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        toast.error(json?.message || t("voidFailed"));
        return;
      }
      toast.success(t("voided", { number: selected.number }));
      if (selected.paidAmount > 0 && (json.data as SaleDetail).tenders.some((tender) => settings.tenderKinds.find((kind) => kind.kind === tender.method)?.cash)) onCashTaken?.();
      refresh();
    } catch {
      toast.error(t("voidFailed"));
    } finally {
      setVoiding(false);
    }
  };

  const canVoid = selected && settings.canVoid && selected.status === "completed" && openSessionId && detail?.registerSessionId === openSessionId;

  const list = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-2 border-b p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input autoFocus value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t("searchPlaceholder")} className="h-10 rounded-xl ps-9" />
        </div>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <input type="checkbox" className="h-3.5 w-3.5 accent-primary" checked={dueOnly} onChange={(event) => setDueOnly(event.target.checked)} />
          {t("dueOnly")}
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {isLoading && sales.length === 0 ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : sales.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">{t("empty")}</p>
        ) : (
          <ul className="divide-y">
            {!search.trim() ? <li className="px-4 py-2 text-small font-medium text-muted-foreground">{t("recentHint")}</li> : null}
            {sales.map((sale) => (
              <li key={sale.id}>
                <button type="button" onClick={() => setSelectedId(sale.id)} className={cn("flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-start transition-colors hover:bg-muted/60", sale.id === selectedId && "bg-muted")}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">
                      {sale.number}
                      {sale.localReceiptNumber ? <span className="ms-1.5 font-mono text-xs font-normal text-muted-foreground">{sale.localReceiptNumber}</span> : null}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {format.relativeTime(new Date(sale.soldAt), now)}
                      {sale.customerName ? ` · ${sale.customerName}` : ""}
                      {sale.status !== "completed" ? ` · ${t(`status.${sale.status}`)}` : ""}
                    </p>
                  </div>
                  <div className="text-end">
                    <p className="text-sm font-semibold tabular-nums">{fp(sale.total)}</p>
                    {sale.due > 0 ? <p className="text-xs font-medium text-status-warning-ink">{t("balanceDue", { amount: fp(sale.due) })}</p> : null}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );

  const detailView = selected ? (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b px-4 py-3">
        <Button type="button" variant="ghost" size="icon" className="h-8 w-8 rounded-full md:hidden" onClick={() => setSelectedId(null)} aria-label={t("back")}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{selected.number}</p>
          <p className="truncate text-xs text-muted-foreground">
            {format.dateTime(new Date(selected.soldAt), { dateStyle: "medium", timeStyle: "short" })}
            {selected.customerName ? ` · ${selected.customerName}` : ""}
            {detail?.customerPhone ? ` · ${detail.customerPhone}` : ""}
          </p>
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {!detail ? (
          <div className="flex justify-center py-6">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <>
            <div>
              <p className="mb-1.5 text-small font-medium text-muted-foreground">{t("items")}</p>
              <ul className="space-y-1 text-sm">
                {detail.lines.map((line) => (
                  <li key={line.id} className="flex justify-between gap-3">
                    <span className="min-w-0 truncate">
                      {line.qty} {line.decimals > 0 ? line.unit : ""} × {line.name}
                      {line.returnedQty > 0 ? <span className="ms-1 text-xs text-muted-foreground">({t("returnedQty", { count: line.returnedQty })})</span> : null}
                    </span>
                    <span className="shrink-0 tabular-nums">{fp(line.amount - line.saleDiscount + (line.tax?.tax ?? 0))}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="mb-1.5 text-small font-medium text-muted-foreground">{t("payments")}</p>
              <ul className="space-y-1 text-sm">
                {detail.tenders.map((tender, index) => (
                  <li key={index} className="flex justify-between gap-3">
                    <span>
                      {tenderLabel(tender.method)}
                      {tender.kind === "balance" ? <span className="ml-1 text-xs text-muted-foreground">{t("balancePayment")}</span> : null}
                    </span>
                    <span className="tabular-nums">{fp(tender.amount)}</span>
                  </li>
                ))}
                {/* A sale a package paid whole took no payment: say "Package", not nothing (nor "On account"). */}
                {detail.tenders.length === 0 && detail.due <= 0 && detail.lines.some((line) => line.packageUse) ? (
                  <li className="flex justify-between gap-3" data-paid-by-package="">
                    <span>{tSafe("pos.complete.package", "Package")}</span>
                    <span className="tabular-nums">{fp(0)}</span>
                  </li>
                ) : null}
                <li className="flex justify-between gap-3 border-t pt-1 font-semibold">
                  <span>{t("total")}</span>
                  <span className="tabular-nums">{fp(detail.total)}</span>
                </li>
                {detail.returnedTotal > 0 ? (
                  <li className="flex justify-between gap-3 text-muted-foreground">
                    <span>{t("refunded")}</span>
                    <span className="tabular-nums">−{fp(detail.returnedTotal)}</span>
                  </li>
                ) : null}
                {detail.due > 0 ? (
                  <li className="flex justify-between gap-3 font-semibold text-status-warning-ink">
                    <span>{detail.dueKind === "credit" ? t("onAccount") : t("balanceDueLabel")}</span>
                    <span className="tabular-nums">{fp(detail.due)}</span>
                  </li>
                ) : null}
              </ul>
            </div>
            {isOffline ? null : <SaleAutoParts key={detail.id} sale={detail} fp={fp} canCharge={Boolean(openSessionId)} registerSessionId={openSessionId} onCharged={onCashTaken} />}
            <POSReceiptSender saleId={detail.id} defaultEmail={detail.customerEmail || undefined} defaultPhone={detail.customerPhone || undefined} receiptChannels={settings.receiptChannels} />
          </>
        )}
      </div>
      <div className="space-y-2 border-t p-3">
        {selected.due > 0 && selected.dueKind === "deposit" && selected.status !== "voided" ? (
          <Button
            type="button"
            className="h-11 w-full rounded-xl"
            onClick={() => {
              requestIdRef.current = newClientRequestId();
              setCollecting(true);
            }}
          >
            <Wallet className="me-2 h-4 w-4" />
            {t("collectBalance", { amount: fp(selected.due) })}
          </Button>
        ) : null}
        {renderSaleActions?.(selected, refresh)}
        {canVoid ? (
          <Button type="button" variant="outline" className="h-10 w-full rounded-xl text-destructive hover:text-destructive" disabled={voiding} onClick={() => void voidSelected()}>
            {voiding ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <Ban className="me-1.5 h-4 w-4" />}
            {t("void")}
          </Button>
        ) : null}
        <Button type="button" variant="outline" className="h-10 w-full rounded-xl" disabled={!detail} onClick={() => detail && onPrint(receiptFor(detail))}>
          <Printer className="me-1.5 h-4 w-4" />
          {t("print")}
        </Button>
        {onPrintGift ? (
          <Button type="button" variant="outline" className="h-10 w-full rounded-xl" disabled={!detail} onClick={() => detail && onPrintGift(receiptFor(detail))} data-gift-receipt="">
            <Printer className="me-1.5 h-4 w-4" />
            {tComplete("giftReceipt")}
          </Button>
        ) : null}
      </div>
    </div>
  ) : (
    <div className="hidden flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground md:flex">{t("selectHint")}</div>
  );

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 animate-in fade-in duration-200"
        onClick={(event) => {
          if (event.target === event.currentTarget) onOpenChange(false);
        }}
      >
        <div role="dialog" aria-modal="true" aria-label={t("title")} className="flex h-[min(42rem,92dvh)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border bg-background shadow-2xl">
          <div className="flex items-center justify-between border-b px-4 py-3">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Receipt className="h-4 w-4" />
              {t("title")}
            </h2>
            <Button type="button" variant="ghost" size="icon" className="h-8 w-8 rounded-full" onClick={() => onOpenChange(false)} aria-label={t("close")}>
              <X className="h-4 w-4" />
            </Button>
          </div>
          {isOffline ? (
            <p className="p-6 text-center text-sm text-muted-foreground">{t("offline")}</p>
          ) : (
            <div className="flex min-h-0 flex-1">
              <div className={cn("flex min-h-0 w-full flex-col md:w-80 md:border-e", selected && "hidden md:flex")}>{list}</div>
              <div className={cn("min-h-0 flex-1 flex-col", selected ? "flex" : "hidden md:flex")}>{detailView}</div>
            </div>
          )}
        </div>
      </div>
      {selected ? (
        <POSTakePaymentDialog
          open={collecting}
          onOpenChange={setCollecting}
          mode="balance"
          total={selected.due}
          itemCount={selected.itemCount}
          discount={null}
          onComplete={(tenders) => collect(tenders)}
          isProcessing={isPaying}
          settings={settings}
          isOffline={isOffline}
          fp={fp}
          customer={selected.customerId ? { _id: selected.customerId, name: selected.customerName } : null}
        />
      ) : null}
    </>
  );
}

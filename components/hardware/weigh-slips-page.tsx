"use client";

import { useState } from "react";
import { useParams } from "next/navigation";
import { printHtmlInBrowser } from "@/lib/pos/receipt-print";
import { Scale } from "@/components/icons/i/scale";
import { Search } from "@/components/icons/i/search";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { RecordCell, RecordEnd, RecordLead, RecordList, RecordLoading, RecordRows, RECORD_ROW, type RecordColumn } from "@/components/common/record-list";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { useRecentLookups } from "@/hooks/use-recent-lookups";
import { ApiClientError, describeApiError } from "@/lib/api/client";
import { useDays } from "@/lib/format/use-days";
import { useMoney } from "@/lib/format/use-money";
import { api, native } from "@/lib/api/native";
import { num, slipHtml, type WeighSlip, type WeighedSale } from "@/lib/hardware/hardware-view";
import { useHardwareT } from "./pickers";

const show = (value: number) => value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Print the slip, then count the print. */
async function printSlip(slip: WeighSlip): Promise<WeighSlip> {
  const counted = (await native(api.POST("/api/v1/weigh-slips/{slipId}/printed", { params: { path: { slipId: slip.id } } }))) as WeighSlip;
  // The app prints through its print frame (lib/printing/print-frame.ts), never a document written by hand.
  printHtmlInBrowser(slipHtml({ ...slip, printCount: slip.printCount }, show), "Weigh slip");
  return counted;
}

/**
 * BT Lane H Hardware (D-776): Sales → Weigh slips, at `/sales/weigh-slips` (shown while Settings → POS "Weighing tare" is
 * on). Find a sale by its number; each weighed line (D-768's gross, tare, net) shows its slip or issues one with the weight
 * the customer was quoted, then prints it (80 mm); a reprint is numbered.
 *
 * POS-107 1D: no list read exists (the API wants a sale number), so the page opens on a sentence that says what to type and where
 * the number is, and the last five numbers looked up on this device; the sale's weighed lines are a `RecordList`. A later server
 * read of the day's weighed sales can fill the empty page.
 */
type Found = { state: "idle" } | { state: "loading"; number: string } | { state: "notFound"; number: string } | { state: "failed"; number: string; message: string; failure: unknown } | { state: "ready"; sale: WeighedSale };

export function WeighSlipsPage({ canIssue }: { canIssue: boolean }) {
  const t = useHardwareT();
  const days = useDays();
  const money = useMoney();
  const handle = String(useParams<{ handle?: string }>()?.handle ?? "");
  const { recent, remember } = useRecentLookups(`posmic:${handle}:weigh-slips:recent`);
  const [number, setNumber] = useState("");
  const [found, setFound] = useState<Found>({ state: "idle" });
  const [quoted, setQuoted] = useState<Record<string, string>>({});

  const find = async (raw: string, options: { keepScreen?: boolean } = {}) => {
    const saleNumber = raw.trim();
    if (!saleNumber) return;
    if (!options.keepScreen) setFound({ state: "loading", number: saleNumber });
    try {
      const sale = (await native(api.GET("/api/v1/weigh-slips", { params: { query: { saleNumber } } }))) as WeighedSale;
      setFound({ state: "ready", sale });
      remember(sale.sale.number);
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 404) setFound({ state: "notFound", number: saleNumber });
      else setFound({ state: "failed", number: saleNumber, message: describeApiError(error, t("hardware.slips.loadFailed", "Could not look up the sale")), failure: error });
    }
  };

  const columns: RecordColumn[] = [
    { key: "item", head: t("hardware.slips.item", "Item"), icon: Scale, width: "minmax(0,1fr)" },
    { key: "quoted", head: t("hardware.slips.quotedColumn", "Quoted"), width: "9rem", end: true },
    { key: "gross", head: t("hardware.slips.gross", "Gross"), width: "6.5rem", end: true },
    { key: "tare", head: t("hardware.slips.tare", "Tare"), width: "6.5rem", end: true },
    { key: "net", head: t("hardware.slips.net", "Net"), width: "7rem", end: true },
    { key: "change", head: t("hardware.slips.priceChange", "Price change"), width: "9rem", end: true },
    { key: "action", width: "11rem" },
  ];

  async function print(line: WeighedSale["lines"][number], sale: WeighedSale) {
    try {
      if (line.slip) await printSlip(line.slip);
      else {
        const text = quoted[line.saleLineId]?.trim();
        const slip = (await native(api.POST("/api/v1/weigh-slips", { body: { saleId: sale.sale.id, saleLineId: line.saleLineId, ...(text ? { quotedQty: Number(text) } : {}) } as never }))) as WeighSlip;
        await printSlip(slip);
      }
      await find(sale.sale.number, { keepScreen: true });
    } catch (error) {
      toast.error(describeApiError(error, line.slip ? t("hardware.slips.printFailed", "The slip could not be printed") : t("hardware.slips.issueFailed", "The slip could not be issued")));
    }
  }

  return (
    <PageShell data-testid="hardware-weigh-slips">
      <PageHeader title={t("hardware.slips.title", "Weigh slips")} description={t("hardware.slips.shortDescription", "What was weighed, and what it changed in the price.")} />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void find(number);
        }}
      >
        <FiltersBar>
          <SearchField label={t("hardware.slips.saleNumber", "Sale number")} value={number} onChange={setNumber} className="max-sm:min-w-0 max-sm:flex-1 max-sm:w-auto" data-testid="weigh-slips-search" />
          <Button type="submit" variant="secondary" className="max-sm:h-11 max-sm:shrink-0" disabled={!number.trim()}>
            {t("hardware.slips.find", "Find")}
          </Button>
        </FiltersBar>
      </form>

      {found.state === "idle" ? (
        <EmptyState
          kind="empty"
          icon={<Scale />}
          title={t("hardware.slips.emptyTitle", "Look up a sale's weights")}
          description={t("hardware.slips.emptyHelp", "Type a sale's number to see its weights. It is at the top of the receipt.")}
          primary={
            recent.length > 0 ? (
              <div className="flex flex-wrap items-center justify-center gap-2" data-testid="weigh-slips-recent">
                <span className="text-small text-ink-2">{t("hardware.slips.recent", "Looked up on this device")}</span>
                {recent.map((entry) => (
                  <Button key={entry} type="button" variant="secondary" size="sm" onClick={() => { setNumber(entry); void find(entry); }}>
                    {entry}
                  </Button>
                ))}
              </div>
            ) : undefined
          }
        />
      ) : found.state === "loading" ? (
        <RecordList columns={columns} aria-busy="true">
          <RecordLoading rows={3} />
        </RecordList>
      ) : found.state === "notFound" ? (
        <EmptyState kind="filtered" icon={<Search />} title={t("hardware.slips.notFound", "No sale with this number")} description={t("hardware.slips.notFoundHelp", "Check the number at the top of the receipt: {number}.", { number: found.number })} />
      ) : found.state === "failed" ? (
        <EmptyState kind="error" title={found.message} failure={found.failure} onRetry={() => void find(found.number)} retryLabel={t("hardware.slips.retry", "Try again")} />
      ) : (
        <section className="space-y-3">
          <p className="text-body text-ink-2">
            <b className="font-semibold text-ink">{found.sale.sale.number}</b>
            {found.sale.sale.customerName ? ` · ${found.sale.sale.customerName}` : ""} · {days.at(found.sale.sale.soldAt)}
          </p>
          {found.sale.lines.length === 0 ? (
            <EmptyState kind="empty" variant="inline" title={t("hardware.slips.noWeighed", "This sale has no weighed line.")} />
          ) : (
            <RecordList columns={columns}>
              <RecordRows>
                {found.sale.lines.map((line) => (
                  <li key={line.saleLineId} className={RECORD_ROW} data-testid="weighed-line">
                    <RecordLead>
                      <span className="block truncate text-body font-semibold text-ink">{line.itemName}</span>
                      <span className="block truncate text-caption text-ink-3">{line.slip ? line.slip.number : t("hardware.slips.noSlip", "No slip yet")}</span>
                      <span className="block text-caption text-ink-2 tabular-nums @3xl/records:hidden">
                        {t("hardware.slips.gross", "Gross")} {num(line.grossQty)} · {t("hardware.slips.tare", "Tare")} {num(line.tareQty)} · {t("hardware.slips.net", "Net")} {num(line.netQty)} {line.unitSymbol}
                      </span>
                    </RecordLead>
                    <RecordCell end>
                      {line.slip ? (
                        line.slip.quotedQty !== null ? num(line.slip.quotedQty) : ""
                      ) : canIssue ? (
                        <Input
                          aria-label={t("hardware.slips.quotedQty", "Quoted weight")}
                          className="h-9 w-28 text-end"
                          inputMode="decimal"
                          placeholder={t("hardware.slips.quotedHint", "Weight")}
                          value={quoted[line.saleLineId] ?? ""}
                          onChange={(event) => setQuoted({ ...quoted, [line.saleLineId]: event.target.value })}
                        />
                      ) : null}
                    </RecordCell>
                    <RecordCell end>{num(line.grossQty)}</RecordCell>
                    <RecordCell end>{num(line.tareQty)}</RecordCell>
                    <RecordCell end className="font-medium text-ink">{num(line.netQty)} {line.unitSymbol}</RecordCell>
                    <RecordCell end>{line.slip && line.slip.quotedQty !== null && num(line.slip.amountDifference) !== 0 ? money(num(line.slip.amountDifference)) : ""}</RecordCell>
                    <RecordEnd className="@3xl/records:justify-end">
                      {line.slip || canIssue ? (
                        <Button type="button" size="sm" variant={line.slip ? "secondary" : "default"} disabled={line.slip?.status === "void"} onClick={() => void print(line, found.sale)}>
                          {line.slip ? (line.slip.printCount > 0 ? t("hardware.slips.reprint", "Reprint") : t("hardware.slips.print", "Print slip")) : t("hardware.slips.issue", "Issue and print")}
                        </Button>
                      ) : null}
                    </RecordEnd>
                  </li>
                ))}
              </RecordRows>
            </RecordList>
          )}
        </section>
      )}
    </PageShell>
  );
}

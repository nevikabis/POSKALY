"use client";

import { useCallback, useEffect, useState } from "react";
import { EmptyState } from "@/components/common/empty-state";
import { FilterField, FiltersBar } from "@/components/common/filters-bar";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, RECORD_ROW, type RecordColumn } from "@/components/common/record-list";
import { Receipt } from "@/components/icons/i/receipt";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { useMoney } from "@/lib/format/use-money";
import { useShopToday } from "@/lib/format/use-shop-today";
import { CHARGE_CODES, chargeTotals, num, type Charge, type ChargeSummaryRow } from "@/lib/hardware/hardware-view";
import { useHardwareT } from "./pickers";

const LABELS: Record<(typeof CHARGE_CODES)[number], string> = { transport: "Transport", loading: "Loading", cutting: "Cutting", other: "Other" };
const show = (value: number) => value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const monthStart = (day: string) => `${day.slice(0, 8)}01`;

/**
 * BT Lane H Hardware (D-776): Sales → Charges, at `/sales/charges` (Settings → Inventory "Invoice charges"): the sales'
 * typed charges by code over business days, net of returns and voids. Never a purchase's landed cost.
 *
 * POS-107 3E: a statement with its total; on a phone each charge is a name with its net and, under it, lines and tax.
 */
export function ChargesPage() {
  const t = useHardwareT();
  const money = useMoney();
  const today = useShopToday();
  const [fromDay, setFromDay] = useState(monthStart(today));
  const [toDay, setToDay] = useState(today);
  const [rows, setRows] = useState<ChargeSummaryRow[] | null>(null);
  const [failure, setFailure] = useState<unknown>(null);

  const load = useCallback(async () => {
    try {
      // A charge nobody put on a sale in these days is not a row of zeros.
      setRows(((await native(api.GET("/api/v1/invoice-charges/summary", { params: { query: { fromDay, toDay } } }))).rows as ChargeSummaryRow[]).filter((row) => row.count > 0));
      setFailure(null);
    } catch (error) {
      setFailure(error);
    }
  }, [fromDay, toDay]);
  useEffect(() => {
    void load();
  }, [load]);

  const columns: RecordColumn[] = [
    { key: "code", head: t("hardware.charges.code", "Charge"), icon: Receipt, width: "minmax(0,1fr)" },
    { key: "count", head: t("hardware.charges.count", "Lines"), width: "5rem", end: true },
    { key: "amount", head: t("hardware.charges.amount", "Before tax"), width: "9rem", end: true },
    { key: "tax", head: t("hardware.charges.tax", "Tax"), width: "8rem", end: true },
    { key: "reversed", head: t("hardware.charges.reversed", "Given back"), width: "9rem", end: true },
    { key: "net", head: t("hardware.charges.net", "Net"), width: "9rem", end: true },
  ];
  const totals = chargeTotals(rows ?? []);
  const cellsOf = (figures: { count: number; amount: number; tax: number; reversed: number; net: number }) => (
    <>
      <RecordCell end>{figures.count}</RecordCell>
      <RecordCell end>{money(figures.amount)}</RecordCell>
      <RecordCell end>{figures.tax !== 0 ? money(figures.tax) : ""}</RecordCell>
      <RecordCell end>{figures.reversed !== 0 ? money(figures.reversed) : ""}</RecordCell>
    </>
  );

  return (
    <PageShell data-testid="hardware-charges">
      <PageHeader title={t("hardware.charges.title", "Charges")} description={t("hardware.charges.shortDescription", "Transport, loading, cutting and other charges on your sales, after returns.")} />
      <FiltersBar>
        <FilterField id="hardware-from-day" label={t("hardware.common.from", "From")}>
          <DateField id="hardware-from-day" value={fromDay} onChange={(value) => setFromDay(value)} />
        </FilterField>
        <FilterField id="hardware-to-day" label={t("hardware.common.to", "To")}>
          <DateField id="hardware-to-day" value={toDay} onChange={(value) => setToDay(value)} />
        </FilterField>
      </FiltersBar>
      {failure ? (
        <EmptyState kind="error" title={t("hardware.charges.loadFailed", "The charges could not be loaded")} failure={failure} onRetry={() => void load()} retryLabel={t("hardware.common.retry", "Try again")} />
      ) : rows && rows.length === 0 ? (
        <EmptyState kind="empty" icon={<Receipt />} title={t("hardware.charges.emptyTitle", "No charges in these days")} description={t("hardware.charges.emptyHelp", "Transport, loading and cutting charges you add to a sale show here. Change the days to look further back.")} />
      ) : (
        <RecordList columns={columns} aria-busy={!rows} data-testid="charges-summary">
          {rows ? (
            <RecordRows>
              {rows.map((row) => {
                const net = num(row.net);
                return (
                  <li key={row.code} className={RECORD_ROW}>
                    <RecordLead>
                      <span className="block truncate text-body font-semibold text-ink">{t(`hardware.charges.codes.${row.code}`, LABELS[row.code])}</span>
                      <RecordFold className="truncate text-caption">{t("hardware.charges.foldLine", "{count, plural, one {# line} other {# lines}}, tax {tax}", { count: row.count, tax: money(num(row.tax)) })}</RecordFold>
                    </RecordLead>
                    {cellsOf({ count: row.count, amount: num(row.amount), tax: num(row.tax), reversed: num(row.reversedTotal), net })}
                    <RecordEnd className="@3xl/records:justify-end">
                      <span className="text-body font-semibold tabular-nums text-ink">{money(net)}</span>
                    </RecordEnd>
                  </li>
                );
              })}
              <li className={`${RECORD_ROW} bg-subtle font-semibold hover:bg-subtle`} data-testid="charges-total">
                <RecordLead>
                  <span className="block truncate text-body font-semibold text-ink">{t("hardware.charges.total", "Total")}</span>
                </RecordLead>
                {cellsOf(totals)}
                <RecordEnd className="@3xl/records:justify-end">
                  <span className="text-body font-semibold tabular-nums text-ink">{money(totals.net)}</span>
                </RecordEnd>
              </li>
            </RecordRows>
          ) : (
            <RecordLoading rows={4} />
          )}
        </RecordList>
      )}
    </PageShell>
  );
}

/** A quotation's or a sales order's planned charges, for its page: add (code, amount, tax rate), void. */
export function PlannedChargesCard({ docKind, docId, canEdit }: { docKind: "quotation" | "sales_order"; docId: string; canEdit: boolean }) {
  const t = useHardwareT();
  const [charges, setCharges] = useState<Charge[] | null>(null);
  const [code, setCode] = useState<(typeof CHARGE_CODES)[number]>("transport");
  const [amount, setAmount] = useState("");
  const [taxRate, setTaxRate] = useState("");
  const [enabled, setEnabled] = useState(false);

  const load = useCallback(async () => {
    try {
      const answer = await native(api.GET("/api/v1/invoice-charges/doc/{docKind}/{docId}", { params: { path: { docKind, docId } } }));
      setCharges(answer.charges as Charge[]);
      setEnabled(answer.enabled === true);
    } catch {
      setCharges([]);
    }
  }, [docKind, docId]);
  useEffect(() => {
    void load();
  }, [load]);

  if (charges === null || (!enabled && charges.length === 0)) return null;
  return (
    <div className="space-y-2 rounded-md border border-line p-3 text-sm" data-testid="planned-charges">
      <div className="font-medium">{t("hardware.charges.planned", "Charges")}</div>
      {charges.length === 0 ? <p className="text-muted-foreground">{t("hardware.charges.none", "No charge.")}</p> : null}
      <ul>
        {charges.map((charge) => (
          <li key={charge.id} className={`flex items-center justify-between gap-2 py-1 ${charge.state === "void" ? "text-muted-foreground line-through" : ""}`}>
            <span>{charge.label}</span>
            <span className="flex items-center gap-2 tabular-nums">
              {show(num(charge.total))}
              {canEdit && charge.state === "active" ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    try {
                      setCharges((await native(api.POST("/api/v1/invoice-charges/charges/{chargeId}/void", { params: { path: { chargeId: charge.id } } }))).charges as Charge[]);
                    } catch (error) {
                      toast.error(describeApiError(error, t("hardware.charges.saveFailed", "The charge could not be changed")));
                    }
                  }}
                >
                  {t("hardware.common.void", "Void")}
                </Button>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      {canEdit && enabled ? (
        <div className="flex flex-wrap items-end gap-2">
          <NativeSelect aria-label={t("hardware.charges.code", "Charge")} value={code} onChange={(event) => setCode(event.target.value as typeof code)}>
            {CHARGE_CODES.map((value) => (
              <option key={value} value={value}>
                {t(`hardware.charges.codes.${value}`, LABELS[value])}
              </option>
            ))}
          </NativeSelect>
          <Input aria-label={t("hardware.charges.amount", "Before tax")} className="h-9 w-[120px]" inputMode="decimal" placeholder={t("hardware.charges.amount", "Before tax")} value={amount} onChange={(event) => setAmount(event.target.value)} />
          <Input aria-label={t("hardware.charges.taxRate", "Tax %")} className="h-9 w-[90px]" inputMode="decimal" placeholder={t("hardware.charges.taxRate", "Tax %")} value={taxRate} onChange={(event) => setTaxRate(event.target.value)} />
          <Button
            size="sm"
            disabled={!(Number(amount) > 0)}
            onClick={async () => {
              try {
                setCharges((await native(api.POST("/api/v1/invoice-charges", { body: { docKind, docId, code, amount: Number(amount), ...(taxRate.trim() ? { taxRate: Number(taxRate) } : {}) } as never }))).charges as Charge[]);
                setAmount("");
              } catch (error) {
                toast.error(describeApiError(error, t("hardware.charges.saveFailed", "The charge could not be added")));
              }
            }}
          >
            {t("hardware.charges.add", "Add charge")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

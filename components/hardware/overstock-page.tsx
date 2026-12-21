"use client";

import { useCallback, useEffect, useState } from "react";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, RECORD_ROW, type RecordColumn } from "@/components/common/record-list";
import { Boxes } from "@/components/icons/i/boxes";
import { MapPin } from "@/components/icons/i/map-pin";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { useDays } from "@/lib/format/use-days";
import { lengthText, maxLevelsBodyOf, num, numOrNull, type MaxLevel, type OverstockAlert, type OverstockRow } from "@/lib/hardware/hardware-view";
import { useHardwareT } from "./pickers";

const KIND_WORDS: Record<string, string> = { purchase_receipt: "Receipt", transfer_in: "Transfer in" };

/**
 * BT Lane H Hardware (D-776): Inventory → Overstock, at `/inventory/overstock` (Settings → Inventory "Maximum stock"): the
 * alerts receipts and transfers raised (mark seen), and every level above its maximum now with the excess.
 *
 * POS-107 3E: both are lists; a failed read says so with a retry instead of "nothing is above its maximum".
 */
export function OverstockPage() {
  const t = useHardwareT();
  const days = useDays();
  const [rows, setRows] = useState<OverstockRow[] | null>(null);
  const [alerts, setAlerts] = useState<OverstockAlert[]>([]);
  const [failure, setFailure] = useState<unknown>(null);

  const load = useCallback(async () => {
    try {
      const [list, open] = await Promise.all([native(api.GET("/api/v1/overstock", { params: { query: {} } })), native(api.GET("/api/v1/overstock/alerts", { params: { query: { status: "open" } } }))]);
      setRows(list.rows as OverstockRow[]);
      setAlerts(open.alerts as OverstockAlert[]);
      setFailure(null);
    } catch (error) {
      setFailure(error);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const columns: RecordColumn[] = [
    { key: "item", head: t("hardware.common.item", "Item"), icon: Boxes, width: "minmax(0,1fr)" },
    { key: "branch", head: t("hardware.common.branch", "Branch"), icon: MapPin, width: "10rem" },
    { key: "onHand", head: t("hardware.overstock.onHand", "On hand"), width: "7rem", end: true },
    { key: "max", head: t("hardware.overstock.max", "Maximum"), width: "7rem", end: true },
    { key: "excess", head: t("hardware.overstock.excess", "Excess"), width: "7rem", end: true },
  ];
  const alertColumns: RecordColumn[] = [
    { key: "item", head: t("hardware.common.item", "Item"), icon: Boxes, width: "minmax(0,1fr)" },
    { key: "branch", head: t("hardware.common.branch", "Branch"), icon: MapPin, width: "10rem" },
    { key: "level", head: t("hardware.overstock.level", "On hand of maximum"), width: "10rem", end: true },
    { key: "why", head: t("hardware.overstock.why", "Raised by"), width: "8rem" },
    { key: "act", width: "6rem" },
  ];
  const nameOf = (row: { productName: string; variantName?: string | null }) => (row.variantName ? `${row.productName} / ${row.variantName}` : row.productName);

  return (
    <PageShell data-testid="hardware-overstock">
      <PageHeader title={t("hardware.overstock.title", "Overstock")} count={rows?.length} description={t("hardware.overstock.shortDescription", "Items a branch holds above their maximum.")} />
      {failure ? (
        <EmptyState kind="error" title={t("hardware.overstock.loadFailed", "The overstock could not be loaded")} failure={failure} onRetry={() => void load()} retryLabel={t("hardware.common.retry", "Try again")} />
      ) : (
        <>
          {alerts.length > 0 ? (
            <section className="space-y-3" data-testid="overstock-alerts">
              <h2 className="text-title-3 font-semibold text-ink">{t("hardware.overstock.alerts", "New alerts")}</h2>
              <RecordList columns={alertColumns}>
                <RecordRows>
                  {alerts.map((alert) => (
                    <li key={alert.id} className={RECORD_ROW}>
                      <RecordLead>
                        <span className="block truncate text-body font-semibold text-ink">{alert.productName}</span>
                        <span className="block truncate text-caption text-ink-3">{days.short(alert.day)}</span>
                        <RecordFold className="truncate text-caption">{`${alert.locationName} · ${lengthText(alert.onHand)} / ${lengthText(alert.maxQty)}`}</RecordFold>
                      </RecordLead>
                      <RecordCell className="text-ink-2">
                        <span className="truncate">{alert.locationName}</span>
                      </RecordCell>
                      <RecordCell end>{`${lengthText(alert.onHand)} / ${lengthText(alert.maxQty)}`}</RecordCell>
                      <RecordCell className="text-ink-2">{t(`hardware.overstock.kinds.${alert.movementKind}`, KIND_WORDS[alert.movementKind] ?? alert.movementKind)}</RecordCell>
                      <RecordEnd className="@3xl/records:justify-end">
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={async () => {
                            try {
                              setAlerts((await native(api.POST("/api/v1/overstock/alerts/{alertId}/seen", { params: { path: { alertId: alert.id } } }))).alerts as OverstockAlert[]);
                            } catch (error) {
                              toast.error(describeApiError(error, t("hardware.overstock.seenFailed", "The alert could not be marked")));
                            }
                          }}
                        >
                          {t("hardware.overstock.seen", "Seen")}
                        </Button>
                      </RecordEnd>
                    </li>
                  ))}
                </RecordRows>
              </RecordList>
            </section>
          ) : null}
          {rows && rows.length === 0 ? (
            <EmptyState kind="empty" icon={<Boxes />} title={t("hardware.overstock.emptyTitle", "Nothing is above its maximum")} description={t("hardware.overstock.emptyHelp", "Set a maximum on an item's page, per branch. When a receipt or transfer takes the stock above it, it shows here.")} />
          ) : (
            <RecordList columns={columns} aria-busy={!rows} data-testid="overstock-table">
              {rows ? (
                <RecordRows>
                  {rows.map((row) => (
                    <li key={`${row.productId}-${row.locationName}-${row.variantName ?? ""}`} className={RECORD_ROW}>
                      <RecordLead>
                        <span className="block truncate text-body font-semibold text-ink">{nameOf(row)}</span>
                        <RecordFold className="truncate text-caption">{`${row.locationName} · ${t("hardware.overstock.foldLine", "{onHand} of {max}", { onHand: lengthText(row.onHand), max: lengthText(row.maxQty) })}`}</RecordFold>
                      </RecordLead>
                      <RecordCell className="text-ink-2">
                        <span className="truncate">{row.locationName}</span>
                      </RecordCell>
                      <RecordCell end>{lengthText(row.onHand)}</RecordCell>
                      <RecordCell end>{lengthText(row.maxQty)}</RecordCell>
                      <RecordEnd className="@3xl/records:justify-end">
                        <span className="text-body font-semibold tabular-nums text-ink">{`+${lengthText(row.excess)}`}</span>
                      </RecordEnd>
                    </li>
                  ))}
                </RecordRows>
              ) : (
                <RecordLoading rows={5} />
              )}
            </RecordList>
          )}
        </>
      )}
    </PageShell>
  );
}

/** The product page's Maximum stock card: each branch's maximum beside its on-hand and reorder level. */
export function MaxStockCard({ productId, canEdit }: { productId: string; canEdit: boolean }) {
  const t = useHardwareT();
  const [levels, setLevels] = useState<MaxLevel[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  const take = (next: MaxLevel[]) => {
    setLevels(next);
    setDrafts(Object.fromEntries(next.map((level) => [level.locationId, numOrNull(level.maxQty) === null ? "" : String(num(level.maxQty))])));
  };
  useEffect(() => {
    native(api.GET("/api/v1/max-stock/{productId}", { params: { path: { productId }, query: {} } }))
      .then((answer) => take(answer.levels as MaxLevel[]))
      .catch(() => setLevels(null));
  }, [productId]);

  if (!levels) return null;
  return (
    <div className="space-y-2 rounded-md border border-line p-3 text-sm" data-testid="max-stock-card">
      <div className="font-medium">{t("hardware.maxStock.title", "Maximum stock")}</div>
      <table className="w-full">
        <tbody>
          {levels.map((level) => (
            <tr key={level.locationId} className="border-t border-line">
              <td className="py-1.5">{level.locationName}</td>
              <td className="text-end tabular-nums text-muted-foreground">
                {t("hardware.maxStock.onHand", "on hand")} {num(level.onHand)}
                {numOrNull(level.reorderLevel) !== null ? ` · ${t("hardware.maxStock.reorder", "reorder at")} ${num(level.reorderLevel)}` : ""}
              </td>
              <td className="w-[120px] ps-2">
                <Input
                  aria-label={`${t("hardware.maxStock.max", "Maximum")}: ${level.locationName}`}
                  className={`h-8 ${num(level.excess) > 0 ? "border-destructive" : ""}`}
                  inputMode="decimal"
                  disabled={!canEdit}
                  value={drafts[level.locationId] ?? ""}
                  onChange={(event) => setDrafts({ ...drafts, [level.locationId]: event.target.value })}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {canEdit ? (
        <Button
          size="sm"
          onClick={async () => {
            try {
              const answer = await native(api.PUT("/api/v1/max-stock/{productId}", { params: { path: { productId } }, body: { levels: maxLevelsBodyOf(drafts) } as never }));
              take(answer.levels as MaxLevel[]);
              toast.success(t("hardware.maxStock.saved", "The maximums were saved"));
            } catch (error) {
              toast.error(describeApiError(error, t("hardware.maxStock.saveFailed", "The maximums could not be saved")));
            }
          }}
        >
          {t("hardware.common.save", "Save")}
        </Button>
      ) : null}
    </div>
  );
}

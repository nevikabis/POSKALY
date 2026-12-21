"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar } from "@/components/common/filters-bar";
import { Boxes } from "@/components/icons/i/boxes";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { cGet, fmtDay, fmtQty, fmtWhen, num, type EquipmentOutRow } from "./logistics-api";
import { ReturnDialog } from "./return-dialog";

/**
 * BT Catering C4 (D-808): Catering → Equipment: everything still out at events, soonest due back first (overdue in red), for a
 * branch or every branch the member sees; a return is recorded here as on the event's tab. The same rows are the
 * "Catering equipment out" report (CSV, PDF) in Reports.
 */
export function EquipmentBoard({ branches, workingBranchId, canReturn }: { branches: Array<{ id: string; name: string }>; workingBranchId: string | null; canReturn: boolean }) {
  const t = useTranslations("catering.c4.equipment");
  const [branchId, setBranchId] = useState(workingBranchId ?? "");
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [rows, setRows] = useState<EquipmentOutRow[] | null>(null);
  const [returning, setReturning] = useState<EquipmentOutRow | null>(null);

  const load = useCallback(async () => {
    try {
      const answer = await cGet<{ rows: EquipmentOutRow[] }>("/logistics/equipment/out", { locationId: branchId || undefined, overdueOnly: overdueOnly || undefined });
      setRows(answer.rows);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [branchId, overdueOnly, t]);
  useEffect(() => void load(), [load]);

  const overdue = rows?.filter((row) => row.overdue).length ?? 0;
  const reportHref = `/reports/operations?report=catering-equipment-out${branchId ? `&location=${branchId}` : ""}`;

  return (
    <div className="space-y-4" data-testid="catering-equipment-board">
      <FiltersBar>
        {branches.length > 1 ? (
          <NativeSelect className="w-56" value={branchId} onChange={(event) => setBranchId(event.target.value)} aria-label={t("branch")}>
            <option value="">{t("allBranches")}</option>
            {branches.map((branch) => (
              <option key={branch.id} value={branch.id}>
                {branch.name}
              </option>
            ))}
          </NativeSelect>
        ) : null}
        <label className="flex items-center gap-2 text-small text-ink-2">
          <Checkbox checked={overdueOnly} onCheckedChange={setOverdueOnly} />
          <span>{t("overdueOnly")}</span>
        </label>
        <Button asChild size="sm" variant="ghost">
          <Link href={reportHref}>{t("asReport")}</Link>
        </Button>
      </FiltersBar>
      {!rows ? (
        <Skeleton className="h-60 w-full" />
      ) : rows.length === 0 ? (
        <EmptyState kind="empty" icon={<Boxes />} title={overdueOnly ? t("noneOverdue") : t("none")} />
      ) : (
        <>
          <p className="text-small text-ink-3">{t("summary", { lines: rows.length, overdue })}</p>
          <table className="w-full text-small">
            <thead className="text-ink-3">
              <tr>
                <th className="text-start font-normal">{t("item")}</th>
                <th className="text-start font-normal">{t("event")}</th>
                <th className="text-start font-normal">{t("serveDate")}</th>
                <th className="text-start font-normal">{t("dueBack")}</th>
                <th className="text-end font-normal">{t("allocated")}</th>
                <th className="text-end font-normal">{t("stillOut")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="align-top">
                  <td>
                    {row.variantName ? `${row.productName} · ${row.variantName}` : row.productName}
                    {row.sku ? <span className="block text-ink-3">{row.sku}</span> : null}
                  </td>
                  <td>
                    <Link className="underline-offset-2 hover:underline" href={`/catering/events/${row.eventId}`}>
                      {row.eventNumber}
                    </Link>
                    <span className="block text-ink-3">{[row.sessionName, row.customerName, branches.length > 1 ? row.locationName : null].filter(Boolean).join(" · ")}</span>
                  </td>
                  <td>{fmtDay(row.serveDate)}</td>
                  <td className={row.overdue ? "font-medium text-status-danger-ink" : ""}>{fmtWhen(row.dueBackAt)}</td>
                  <td className="text-end tabular-nums">{fmtQty(row.qty)}</td>
                  <td className="text-end tabular-nums">{fmtQty(row.outstanding)}</td>
                  <td className="text-end">
                    {canReturn && num(row.outstanding) > 0 ? (
                      <Button size="sm" variant="ghost" onClick={() => setReturning(row)}>
                        {t("return")}
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {returning ? (
        <ReturnDialog
          allocation={returning}
          onClose={() => setReturning(null)}
          onDone={() => {
            setReturning(null);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}

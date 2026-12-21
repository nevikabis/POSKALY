"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Check } from "@/components/icons/i/check";
import { Loader2 } from "@/components/icons/i/loader-2";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateCell } from "@/components/ui/data-table";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { TableFrame } from "@/components/common/table-frame";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { SerialStatus } from "@/lib/inventory/serial-values";

interface FlaggedRow {
  _id: string;
  serial: string;
  productName: string;
  status: SerialStatus;
  locationName: string | null;
  saleId: string | null;
  flaggedAt: string;
}

/**
 * CRM 2 P36 (X2-B): the managers' list of flagged units: an offline sale
 * named them while they were not on its shelf. Each is checked by hand (the
 * stock corrected with an adjustment or a count), then marked checked; the
 * unit's history keeps who did it.
 */
export function FlaggedSerials({ canClear }: { canClear: boolean }) {
  const t = useTranslations("inventory.serials");
  const [rows, setRows] = useState<FlaggedRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    apiClient
      .get<{ items: FlaggedRow[] }>("/api/serials/flagged")
      .then((data) => setRows(data.items))
      .catch(() => setRows([]));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const clear = async (row: FlaggedRow) => {
    setBusy(row._id);
    try {
      await apiClient.post(`/api/serials/${row._id}/unflag`, {}, { headers: { "Idempotency-Key": `serial-unflag-${row._id}-${crypto.randomUUID()}` } });
      toast.success(t("flagged.cleared", { serial: row.serial }));
      setRows((current) => (current ?? []).filter((entry) => entry._id !== row._id));
    } catch (error) {
      toast.error(describeApiError(error, t("flagged.clearFailed")));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card data-testid="flagged-serials">
      <CardHeader>
        <CardTitle>{t("flagged.title")}</CardTitle>
        <CardDescription>{t("flagged.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        {rows === null ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> {t("pick.loading")}
          </p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("flagged.none")}</p>
        ) : (
          <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead>{t("flagged.serial")}</TableHead>
                <TableHead>{t("flagged.item")}</TableHead>
                <TableHead>{t("history.branch")}</TableHead>
                <TableHead>{t("flagged.state")}</TableHead>
                <TableHead>{t("flagged.when")}</TableHead>
                {canClear ? <TableHead className="text-end" /> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row._id}>
                  <TableCell className="font-mono text-xs">
                    {row.saleId ? (
                      <Link href={`/sales/${row.saleId}`} className="underline-offset-2 hover:underline">
                        {row.serial}
                      </Link>
                    ) : (
                      row.serial
                    )}
                  </TableCell>
                  <TableCell>{row.productName}</TableCell>
                  <TableCell>{row.locationName ?? "—"}</TableCell>
                  <TableCell>{t(`status.${row.status}`)}</TableCell>
                  <TableCell>
                    <DateCell date={row.flaggedAt} format="long" />
                  </TableCell>
                  {canClear ? (
                    <TableCell className="text-end">
                      <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void clear(row)}>
                        {busy === row._id ? <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" /> : <Check className="me-1 h-3.5 w-3.5" />}
                        {t("flagged.clear")}
                      </Button>
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </TableFrame>
        )}
      </CardContent>
    </Card>
  );
}

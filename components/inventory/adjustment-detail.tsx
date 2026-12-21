"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Check } from "@/components/icons/i/check";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Scale } from "@/components/icons/i/scale";
import { X } from "@/components/icons/i/x";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { DateCell } from "@/components/ui/data-table";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { FactList } from "@/components/common/fact-list";
import { IconTile } from "@/components/common/icon-tile";
import { PageShell } from "@/components/common/page-shell";
import { RecordHeader } from "@/components/common/record-header";
import { RecordLayout } from "@/components/common/record-layout";
import { TableFrame, TOTAL_ROW } from "@/components/common/table-frame";
import {
  AdjustmentStatusBadge,
  useAdjustmentReasonLabel,
  useFormatQuantity,
  useFormatSigned,
} from "@/components/inventory/inventory-ui";
import { SerialEntryField } from "@/components/inventory/serials/serial-entry-field";
import { SerialPickField } from "@/components/inventory/serials/serial-pick-field";
import { useSerialItems } from "@/components/inventory/serials/use-serial-items";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { serialEntriesPayload } from "@/lib/inventory/serial-entry";
import type { SerialEntry } from "@/lib/inventory/serial-rules";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { AdjustmentView } from "@/lib/inventory/adjustments";
import { useCurrency } from "@/providers/currency-provider";

/** One adjustment: its lines with the stock before and after, and, while it waits, the decision. */
export function AdjustmentDetail({ adjustment }: { adjustment: AdjustmentView }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const reasonLabel = useAdjustmentReasonLabel();
  const formatQuantity = useFormatQuantity();
  const formatSigned = useFormatSigned();
  const { formatPrice } = useCurrency();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  // CRM 2 P35: the approval names the units of the items with serial numbers it moves.
  const serialItems = useSerialItems(useMemo(() => (adjustment.canDecide ? adjustment.lines.map((line) => line.productId) : []), [adjustment]));
  const serialLines = adjustment.lines.filter((line) => serialItems.has(line.productId) && line.qtyChange !== 0);
  const lineKey = (line: { productId: string; variantId?: string | null }) => `${line.productId}|${line.variantId ?? ""}`;
  const [serialsIn, setSerialsIn] = useState<Record<string, SerialEntry[]>>({});
  const [serialsOut, setSerialsOut] = useState<Record<string, string[]>>({});
  const named = (line: (typeof serialLines)[number]) =>
    (line.qtyChange > 0 ? (serialsIn[lineKey(line)]?.length ?? 0) : (serialsOut[lineKey(line)]?.length ?? 0)) === Math.abs(line.qtyChange);

  const decide = async (action: "approve" | "reject") => {
    const unnamed = action === "approve" ? serialLines.find((line) => !named(line)) : undefined;
    if (unnamed) return toast.error(t("inventory.serials.entry.needed", { name: unnamed.productName, count: Math.abs(unnamed.qtyChange) }));
    setBusy(action);
    try {
      await apiClient.post(
        `/api/inventory/adjustments/${adjustment.id}/${action}`,
        {
          note: note.trim() || undefined,
          ...(action === "approve" && serialLines.length > 0
            ? {
                serials: serialLines.map((line) => ({
                  productId: line.productId,
                  variantId: line.variantId ?? null,
                  serials: line.qtyChange > 0 ? serialEntriesPayload(serialsIn[lineKey(line)] ?? []) : (serialsOut[lineKey(line)] ?? []),
                })),
              }
            : {}),
        },
        { headers: { "Idempotency-Key": `adjust-${action}-${adjustment.id}-${crypto.randomUUID()}` } },
      );
      toast.success(
        action === "approve"
          ? tSafe("inventory.adjustments.approved", "{number} was approved and applied", { number: adjustment.number })
          : tSafe("inventory.adjustments.rejectedToast", "{number} was rejected", { number: adjustment.number }),
      );
      router.refresh();
    } catch (error) {
      // A 409 says why: the stock no longer covers it, or someone else decided first.
      toast.error(describeApiError(error, tSafe("inventory.adjustments.decideFailed", "The decision was not saved")));
    } finally {
      setBusy(null);
    }
  };

  const source =
    adjustment.source && adjustment.source.kind !== "manual" && adjustment.source.kind !== "inventory_screen"
      ? (adjustment.source.number ?? adjustment.source.kind.replace("_", " "))
      : null;

  return (
    <PageShell width="record" data-testid="adjustment-detail">
      <RecordHeader
        thumb={<IconTile icon={<Scale aria-hidden />} size="lg" />}
        title={adjustment.number}
        status={<AdjustmentStatusBadge status={adjustment.status} />}
        meta={[adjustment.locationName, reasonLabel(adjustment.reason)]}
        secondary={[
          <Button key="back" variant="secondary" asChild>
            <Link href="/inventory/adjustments">{tSafe("inventory.adjustments.backToList", "All adjustments")}</Link>
          </Button>,
        ]}
      />

      <RecordLayout
        railLabel={tSafe("inventory.adjustments.railLabel", "Adjustment details")}
        rail={
          // The branch and the reason are in the header's line: a fact is not repeated.
          <FactList
            title={tSafe("inventory.adjustments.detailsTitle", "Details")}
            facts={[
              { key: "by", label: tSafe("inventory.adjustments.requestedBy", "Requested by"), value: adjustment.requestedBy.name ?? "—" },
              { key: "date", label: tSafe("inventory.adjustments.date", "Date"), value: <DateCell date={adjustment.createdAt} format="datetime" /> },
              {
                key: "decided",
                label: adjustment.status === "rejected" ? tSafe("inventory.adjustments.rejectedBy", "Rejected by") : tSafe("inventory.adjustments.approvedBy", "Approved by"),
                value: adjustment.decidedBy ? (adjustment.decidedBy.name ?? "—") : null,
              },
              { key: "source", label: tSafe("inventory.adjustments.source", "Source"), value: source },
              { key: "note", label: tSafe("inventory.adjustments.note", "Note"), value: adjustment.note },
              { key: "decisionNote", label: tSafe("inventory.adjustments.decisionNote", "Decision note"), value: adjustment.decisionNote },
            ]}
          />
        }
      >
      <Card>
        <CardHeader>
          <CardTitle>{tSafe("inventory.adjustments.itemsTitle", "Items")}</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <TableFrame bare>
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("inventory.list.product", "Product")}</TableHead>
                <TableHead className="text-end">{tSafe("inventory.adjustments.change", "Change")}</TableHead>
                <TableHead className="text-end">{tSafe("inventory.adjustments.before", "Before")}</TableHead>
                <TableHead className="text-end">{tSafe("inventory.adjustments.afterColumn", "After")}</TableHead>
                {adjustment.totalValueChange !== undefined ? (
                  <TableHead className="text-end">{tSafe("inventory.list.value", "Value")}</TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {adjustment.lines.map((line) => (
                <TableRow key={`${line.productId}-${line.variantId ?? "main"}`}>
                  <TableCell>
                    <div className="font-medium">{line.variantName ? `${line.productName} / ${line.variantName}` : line.productName}</div>
                    {line.sku ? <div className="font-mono text-caption text-ink-3">{line.sku}</div> : null}
                  </TableCell>
                  <TableCell className={`text-end font-medium tabular-nums ${line.qtyChange < 0 ? "text-status-danger-ink" : "text-status-success-ink"}`}>
                    {formatSigned(line.qtyChange)}
                  </TableCell>
                  <TableCell className="text-end tabular-nums text-ink-3">{line.qtyBefore !== undefined ? formatQuantity(line.qtyBefore) : "—"}</TableCell>
                  <TableCell className="text-end tabular-nums">{line.qtyAfter !== undefined ? formatQuantity(line.qtyAfter) : "—"}</TableCell>
                  {adjustment.totalValueChange !== undefined ? (
                    <TableCell className="text-end tabular-nums">
                      {typeof line.unitCost === "number" ? formatPrice(line.qtyChange * line.unitCost) : "—"}
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
            <tfoot>
              <TableRow className={TOTAL_ROW}>
                <TableCell>{tSafe("inventory.adjustments.total", "Total")}</TableCell>
                <TableCell className="text-end tabular-nums">{formatSigned(adjustment.totalQtyChange)}</TableCell>
                <TableCell colSpan={2} />
                {adjustment.totalValueChange !== undefined ? (
                  <TableCell className="text-end tabular-nums">{formatPrice(adjustment.totalValueChange)}</TableCell>
                ) : null}
              </TableRow>
            </tfoot>
          </TableFrame>
        </CardContent>
      </Card>

      {adjustment.canDecide ? (
        <Card data-testid="adjustment-decision">
          <CardHeader>
            <CardTitle>{tSafe("inventory.adjustments.decisionTitle", "Decision")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {serialLines.map((line) =>
              line.qtyChange > 0 ? (
                <SerialEntryField
                  key={lineKey(line)}
                  idPrefix={`approve-${line.productId}`}
                  name={line.productName}
                  entries={serialsIn[lineKey(line)] ?? []}
                  quantity={line.qtyChange}
                  disabled={busy !== null}
                  onChange={(next) => setSerialsIn((current) => ({ ...current, [lineKey(line)]: next }))}
                />
              ) : (
                <SerialPickField
                  key={lineKey(line)}
                  idPrefix={`approve-${line.productId}`}
                  name={line.productName}
                  quantity={-line.qtyChange}
                  value={serialsOut[lineKey(line)] ?? []}
                  shelf={{ productId: line.productId, variantId: line.variantId, locationId: adjustment.locationId }}
                  disabled={busy !== null}
                  onChange={(next) => setSerialsOut((current) => ({ ...current, [lineKey(line)]: next }))}
                />
              ),
            )}
            <Textarea
              value={note}
              maxLength={500}
              rows={2}
              onChange={(event) => setNote(event.target.value)}
              placeholder={tSafe("inventory.adjustments.decisionPlaceholder", "A note for the record (optional)")}
              disabled={busy !== null}
            />
            <div className="flex flex-wrap gap-2">
              <Button type="button" disabled={busy !== null} onClick={() => void decide("approve")}>
                {busy === "approve" ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <Check className="me-1.5 h-4 w-4" />}
                {tSafe("inventory.adjustments.approve", "Approve and apply")}
              </Button>
              <Button type="button" variant="secondary" disabled={busy !== null} onClick={() => void decide("reject")}>
                {busy === "reject" ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <X className="me-1.5 h-4 w-4" />}
                {tSafe("inventory.adjustments.reject", "Reject")}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}
      </RecordLayout>
    </PageShell>
  );
}

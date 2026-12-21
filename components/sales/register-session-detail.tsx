"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { Banknote } from "@/components/icons/i/banknote";
import { Landmark } from "@/components/icons/i/landmark";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Printer } from "@/components/icons/i/printer";
import { toast } from "@/components/ui/toast-notification";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/common/empty-state";
import { FactList, type Fact } from "@/components/common/fact-list";
import { IconTile } from "@/components/common/icon-tile";
import { RecordHeader } from "@/components/common/record-header";
import { RecordLayout } from "@/components/common/record-layout";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame, TOTAL_ROW } from "@/components/common/table-frame";
import { useDateTimeText } from "@/components/ui/data-table";
import { SessionStatusBadge, useTenderLabel } from "@/components/sales/sales-ui";
import { cn } from "@/lib/utils";
import type { RegisterSessionView } from "@/lib/pos/register-session-dto";
import { TENDER_KINDS } from "@/lib/settings/sections/tenders";
import { useCurrencyFormatter } from "@/providers/currency-provider";

/** One drawer: the X report while it is open, the Z report once it closed. */
export function RegisterSessionDetail({ session, canApprove = false, timeZone }: { session: RegisterSessionView; canApprove?: boolean; timeZone?: string }) {
  const t = useTranslations();
  const router = useRouter();
  // Shift R4: a drawer closed offline past the variance limit, approved here.
  const [approving, setApproving] = React.useState(false);
  const approve = async () => {
    setApproving(true);
    try {
      const res = await fetch(`/api/sales/register-sessions/${encodeURIComponent(session._id)}/approve`, { method: "POST" });
      const json = (await res.json().catch(() => null)) as { success?: boolean; message?: string } | null;
      if (!res.ok || !json?.success) throw new Error(json?.message || t("pos.varianceApproval.approveFailed"));
      toast.success(t("pos.varianceApproval.approved"));
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("pos.varianceApproval.approveFailed"));
    } finally {
      setApproving(false);
    }
  };
  const ts = useTranslations("sales.sessions");
  const cores = useTranslations("autoParts.cores");
  const tSafe = useFallbackTranslator(t);
  const tenderLabel = useTenderLabel();
  const fp = useCurrencyFormatter(session.currency);
  // The business's clock, as the list and Sales History show the same drawer.
  const when = useDateTimeText(timeZone);
  // Shift R2: a drawer counted note by note.
  const breakdown = (lines: Array<{ value: number; qty: number }>) => lines.map((line) => `${fp(line.value)} × ${line.qty}`).join(", ");

  const closing = session.closing;
  const totals = session.totals;
  const expected = closing?.expected ?? totals?.expected;
  const hotelMoney = [
    ["hotelDeposits", closing?.hotelDeposits ?? totals?.hotelDeposits ?? 0],
    ["hotelPayments", closing?.hotelPayments ?? totals?.hotelPayments ?? 0],
    ["hotelRefunds", closing?.hotelRefunds ?? totals?.hotelRefunds ?? 0],
  ] as const;
  const kinds = TENDER_KINDS.filter((kind) => kind !== "credit").filter((kind) => (expected?.[kind] ?? 0) !== 0 || (closing?.counted[kind] ?? 0) !== 0 || kind === "cash");

  const needsApproval = Boolean(closing?.needsApproval);
  const amount = (value: number | undefined) => (value !== undefined && value > 0 ? fp(value) : null);
  // What the strip does not say: the sales count and the gross sales are in the strip, so they are not here again.
  const facts: Fact[] = [
    { key: "opened", label: ts("columns.opened"), value: `${when(session.openedAt)}${session.openedBy ? ` · ${session.openedBy}` : ""}` },
    { key: "closed", label: ts("columns.closed"), value: session.closedAt ? `${when(session.closedAt)}${session.closedBy ? ` · ${session.closedBy}` : ""}` : ts("stillOpen") },
    { key: "float", label: ts("openingFloat"), value: fp(session.openingFloat) },
    { key: "openingCount", label: t("pos.cashCount.openingBreakdown"), value: session.openingCount?.length ? breakdown(session.openingCount) : null },
    { key: "closingCount", label: t("pos.cashCount.closingBreakdown"), value: closing?.cashCount?.length ? breakdown(closing.cashCount) : null },
    // Shift R3: the float against what the last shift left, why, and where the closing cash went.
    {
      key: "openingDifference",
      label: t("pos.shiftOpen.openingDifference"),
      value: session.openingExpected !== undefined && session.openingExpected !== session.openingFloat ? fp(session.openingFloat - session.openingExpected) : null,
    },
    { key: "openingNote", label: t("pos.shiftOpen.openingNote"), value: session.openingNote },
    { key: "left", label: t("pos.shiftOpen.leaveInDrawer"), value: closing?.cashLeft !== undefined ? fp(closing.cashLeft) : null },
    { key: "dropped", label: t("pos.shiftOpen.dropped"), value: closing?.cashLeft !== undefined ? fp(closing.cashDropped ?? 0) : null },
    // Shift R5: each cashier's part, when more than one worked the drawer.
    ...(session.cashiers.length > 1
      ? session.cashiers.map((person) => ({
          key: `cashier-${person.id}`,
          label: person.name || "—",
          value: `${t("pos.shiftCashiers.summary", { count: person.salesCount, gross: fp(person.grossSales) })} · ${t("pos.shiftCashiers.cash", { amount: fp(person.cashTaken + person.cashIn - person.cashOut) })}`,
        }))
      : []),
    // Shift R4: a count off past the limit, approved or waiting for it.
    { key: "approvedBy", label: t("pos.varianceApproval.approvedBy"), value: session.approvedBy ?? (needsApproval ? t("pos.varianceApproval.waiting") : null) },
    { key: "refunds", label: ts("refunds"), value: fp(closing?.refunds ?? totals?.refunds ?? 0) },
    { key: "coreDepositsIn", label: cores("drawerIn"), value: amount(closing?.coreDepositsIn ?? totals?.coreDepositsIn) },
    { key: "coreDepositsOut", label: cores("drawerOut"), value: amount(closing?.coreDepositsOut ?? totals?.coreDepositsOut) },
    { key: "receipts", label: tSafe("receivables.sessionReceipts", "Dues received"), value: amount(closing?.receipts ?? totals?.receipts) },
    { key: "note", label: ts("note"), value: closing?.note },
  ];

  return (
    <div className="space-y-4" data-testid="register-session-detail">
      <RecordHeader
        title={session.number}
        thumb={<IconTile icon={<Landmark />} className="size-full rounded-card [&_svg:not([class*='size-'])]:size-7" />}
        status={<SessionStatusBadge status={session.status} />}
        meta={`${session.registerName} · ${session.locationName}`}
        secondary={[
          <Button key="print" variant="secondary" onClick={() => window.print()}>
            <Printer className="me-1.5 h-4 w-4" />
            {t("common.print")}
          </Button>,
          <Button key="back" variant="secondary" asChild>
            <Link href="/sales/register-sessions">{ts("backToList")}</Link>
          </Button>,
        ]}
        primary={
          needsApproval && canApprove ? (
            <Button disabled={approving} onClick={() => void approve()}>
              {approving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <CheckCircle2 className="me-1.5 h-4 w-4" />}
              {t("pos.varianceApproval.approve")}
            </Button>
          ) : undefined
        }
      >
        <StatStrip>
          <StatStripCell label={ts("columns.expectedCash")} value={expected?.cash == null ? "—" : fp(expected.cash)} strong />
          {closing ? <StatStripCell label={ts("columns.variance")} value={fp(closing.totalVariance)} tone={closing.totalVariance < 0 ? "rose" : undefined} /> : null}
          <StatStripCell label={ts("columns.sales")} value={String(closing?.salesCount ?? totals?.salesCount ?? 0)} />
          <StatStripCell label={ts("grossSales")} value={fp(closing?.grossSales ?? totals?.grossSales ?? 0)} />
        </StatStrip>
      </RecordHeader>

      <RecordLayout railLabel={ts("detailsTitle")} rail={<FactList title={ts("detailsTitle")} facts={facts} />}>
        <Card>
          <CardHeader>
            <CardTitle>{session.status === "open" ? ts("xReport") : ts("zReport")}</CardTitle>
          </CardHeader>
          <CardContent>
            <TableFrame bare data-phone-lines="">
              <TableHeader>
                <TableRow>
                  <TableHead>{ts("columns.tender")}</TableHead>
                  <TableHead className="text-end">{ts("columns.expected")}</TableHead>
                  <TableHead className="text-end">{ts("columns.counted")}</TableHead>
                  <TableHead className="text-end">{ts("columns.variance")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {kinds.map((kind) => {
                  const variance = closing?.variance[kind];
                  return (
                    <TableRow key={kind}>
                      <TableCell className="font-medium" data-line="title">{tenderLabel(kind)}</TableCell>
                      <TableCell className="text-end tabular-nums" data-line="fact" data-label={ts("columns.expected")}>{fp(expected?.[kind] ?? 0)}</TableCell>
                      <TableCell className="text-end tabular-nums" data-line={closing ? "fact" : undefined} data-label={ts("columns.counted")}>{closing ? fp(closing.counted[kind] ?? 0) : "—"}</TableCell>
                      <TableCell className={cn("text-end font-semibold tabular-nums", variance !== undefined && variance < 0 && "text-status-danger-ink", variance !== undefined && variance > 0 && "text-status-warning-ink")} data-line={variance === undefined ? undefined : "end"}>
                        {variance === undefined ? "—" : fp(variance)}
                      </TableCell>
                    </TableRow>
                  );
                })}
                {closing ? (
                  <TableRow className={TOTAL_ROW}>
                    <TableCell className="font-semibold" data-line="title">{ts("totalVariance")}</TableCell>
                    <TableCell />
                    <TableCell />
                    <TableCell className={cn("text-end font-semibold tabular-nums", closing.totalVariance < 0 && "text-status-danger-ink", closing.totalVariance > 0 && "text-status-warning-ink")} data-line="end">{fp(closing.totalVariance)}</TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </TableFrame>
            <dl className="mt-4 grid gap-x-6 gap-y-2 text-small sm:grid-cols-2">
              <CashFigure label={ts("cashIn")} value={fp(closing?.cashIn ?? totals?.cashIn ?? 0)} />
              <CashFigure label={ts("cashOut")} value={fp(closing?.cashOut ?? totals?.cashOut ?? 0)} />
            </dl>
          </CardContent>
        </Card>

      <Card>
        <CardHeader>
          <CardTitle>{ts("cashEvents")}</CardTitle>
        </CardHeader>
        <CardContent>
          {session.cashEvents.length === 0 ? (
            <EmptyState kind="empty" size="sm" icon={<Banknote />} title={ts("noCashEvents")} />
          ) : (
            <TableFrame bare data-phone-lines="">
              <TableHeader>
                <TableRow>
                  <TableHead>{ts("columns.when")}</TableHead>
                  <TableHead>{ts("columns.kind")}</TableHead>
                  <TableHead>{ts("columns.reason")}</TableHead>
                  <TableHead>{ts("columns.by")}</TableHead>
                  <TableHead className="text-end">{ts("columns.amount")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {session.cashEvents.map((event, index) => (
                  <TableRow key={index}>
                    <TableCell className="text-caption" data-line="fact">{when(event.at)}</TableCell>
                    <TableCell className="font-medium" data-line="title">{ts(`eventKind.${event.kind}`)}</TableCell>
                    <TableCell data-line="fact">
                      {event.reason}
                      {event.returnNumber ? ` (${event.returnNumber})` : ""}
                    </TableCell>
                    <TableCell data-line="fact">
                      {event.by ?? "—"}
                      {/* Roles review 10: the manager who approved this movement. */}
                      {event.approvedBy ? <span className="block text-caption text-ink-3">{`${t("pos.managerApproval.approvedBy")}: ${event.approvedBy}`}</span> : null}
                    </TableCell>
                    <TableCell className={cn("text-end tabular-nums", (event.kind === "out" || event.kind === "refund") && "text-status-danger-ink")} data-line="end">
                      {event.kind === "out" || event.kind === "refund" ? "-" : ""}
                      {fp(event.amount)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </TableFrame>
          )}
        </CardContent>
      </Card>
      </RecordLayout>
    </div>
  );
}

function CashFigure({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-4 border-t border-border pt-2">
      <dt className="text-ink-3">{label}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  );
}

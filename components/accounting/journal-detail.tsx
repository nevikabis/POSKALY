"use client";

import { useState } from "react";
import { ExternalLink } from "@/components/icons/i/external-link";
import { Info } from "@/components/icons/i/info";
import { Undo2 } from "@/components/icons/i/undo-2";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { StatusBadge } from "@/components/common/status-badge";
import { TableFrame, TOTAL_ROW } from "@/components/common/table-frame";
import { Fact, useAccountingLabels, useMoney } from "@/components/accounting/accounting-ui";
import { JournalAttachments } from "@/components/accounting/journal-attachments";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { JournalAttachmentView } from "@/lib/accounting/journal-attachment-rules";
import type { JournalDetail } from "@/lib/accounting/journal-read";
import { sourceHref } from "@/lib/accounting/source-links";

/**
 * One journal: what caused it, its lines, whether it was reversed, and the
 * files kept with it. A journal typed by hand can be reversed here.
 */
export function JournalDetailView({
  journal,
  attachments,
  canPost,
}: {
  journal: JournalDetail;
  attachments: JournalAttachmentView[];
  canPost: boolean;
}) {
  const { t, tSafe, accountName, sourceLabel } = useAccountingLabels();
  const money = useMoney();
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const party = journal.lines.find((line) => line.party)?.party ?? null;
  const documentHref = journal.source.kind === "manual" ? null : sourceHref(journal.source, party);
  const debit = journal.lines.reduce((sum, line) => sum + line.debit, 0);
  const credit = journal.lines.reduce((sum, line) => sum + line.credit, 0);
  const reversible = canPost && journal.source.kind === "manual" && !journal.reversalOf && !journal.reversedBy && journal.hiddenLines === 0;

  const reverse = async () => {
    setBusy(true);
    try {
      const { journal: reversal } = await apiClient.post<{ journal: { id: string; number: string } }>(
        `/api/accounting/journals/${journal.id}/reverse`,
        {},
        { headers: { "Idempotency-Key": `reverse-${journal.id}` } },
      );
      toast.success(tSafe("accounting.journal.reversed", "{number} reverses it", { number: reversal.number }));
      router.push(`/accounting/journals/${reversal.id}`);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("accounting.journal.reverseFailed", "The journal was not reversed")));
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <PageShell data-testid="journal-detail">
      <PageHeader
        title={journal.number}
        status={journal.reversalOf ? <StatusBadge domain="journal" state="reversal" label={tSafe("accounting.journals.reversal", "Reversal")} /> : null}
        description={`${journal.day} · ${sourceLabel(journal.source.kind)}${journal.source.ref ? ` ${journal.source.ref}` : ""}`}
        secondary={[
          reversible ? (
            <Button key="reverse" variant="secondary" onClick={() => setConfirming(true)} disabled={busy}>
              <Undo2 className="me-1.5 h-4 w-4" />
              {tSafe("accounting.journal.reverse", "Reverse")}
            </Button>
          ) : undefined,
        ]}
      />

      {journal.redirectedFrom ? (
        <div className="flex items-start gap-2 rounded-control border border-status-warning-line bg-status-warning-soft px-3 py-2 text-small text-status-warning-ink">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <p>
            {tSafe(
              "accounting.journal.redirected",
              "Dated {original}, which falls in {period}, a closed period: it was posted on {day}, the first day still open.",
              { original: journal.originalDay ?? "", period: journal.redirectedFrom, day: journal.day },
            )}
          </p>
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("accounting.journal.details", "Details")}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 text-small sm:grid-cols-2">
          <Fact label={tSafe("accounting.journals.date", "Date")} value={journal.day} />
          <Fact
            label={tSafe("accounting.journals.source", "Source")}
            value={
              documentHref ? (
                <Link href={documentHref} className="inline-flex items-center gap-1 text-action-ink hover:underline">
                  {sourceLabel(journal.source.kind)} {journal.source.ref ?? ""}
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                </Link>
              ) : (
                `${sourceLabel(journal.source.kind)} ${journal.source.ref ?? ""}`.trim()
              )
            }
          />
          {journal.location ? <Fact label={tSafe("accounting.journals.branch", "Branch")} value={journal.location.name} /> : null}
          <Fact label={tSafe("accounting.journals.amount", "Amount")} value={money(journal.amount)} />
          {journal.postedBy.name ? <Fact label={tSafe("accounting.journal.postedBy", "Posted by")} value={journal.postedBy.name} /> : null}
          {journal.reversalOf ? (
            <Fact
              label={tSafe("accounting.journal.reverses", "Reverses")}
              value={<Link href={`/accounting/journals/${journal.reversalOf.id}`} className="text-action-ink hover:underline">{journal.reversalOf.number}</Link>}
            />
          ) : null}
          {journal.reversedBy ? (
            <Fact
              label={tSafe("accounting.journal.reversedBy", "Reversed by")}
              value={<Link href={`/accounting/journals/${journal.reversedBy.id}`} className="text-action-ink hover:underline">{journal.reversedBy.number}</Link>}
            />
          ) : null}
          {journal.memo ? <Fact label={tSafe("accounting.journals.memo", "Memo")} value={journal.memo} wide /> : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("accounting.journal.lines", "Lines")}</CardTitle>
        </CardHeader>
        <CardContent>
          {/* The frame every non-list table sits in, its total as ReportTable draws one. */}
          <TableFrame bare data-testid="journal-lines">
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("accounting.journal.account", "Account")}</TableHead>
                <TableHead className="hidden md:table-cell">{tSafe("accounting.journals.branch", "Branch")}</TableHead>
                <TableHead className="text-end">{tSafe("accounting.journal.debit", "Debit")}</TableHead>
                <TableHead className="text-end">{tSafe("accounting.journal.credit", "Credit")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {journal.lines.map((line) => (
                <TableRow key={line.id}>
                  <TableCell>
                    <Link href={`/accounting/ledger?account=${line.accountId}`} className="hover:underline">
                      <span className="font-mono text-xs text-muted-foreground">{line.accountCode}</span>{" "}
                      <span className="font-medium">{accountName({ name: line.accountName, systemKey: line.systemKey })}</span>
                    </Link>
                    {line.party ? (
                      <div className="text-xs text-muted-foreground">
                        {line.party.type === "customer" ? tSafe("accounting.journal.customer", "Customer") : tSafe("accounting.journal.supplier", "Supplier")}: {line.party.name}
                      </div>
                    ) : null}
                    {line.memo ? <div className="text-xs text-muted-foreground">{line.memo}</div> : null}
                    <div className="text-xs text-muted-foreground md:hidden">{line.location?.name ?? ""}</div>
                  </TableCell>
                  <TableCell className="hidden text-muted-foreground md:table-cell">{line.location?.name ?? "—"}</TableCell>
                  <TableCell className="text-end tabular-nums">{money(line.debit, { blankZero: true })}</TableCell>
                  <TableCell className="text-end tabular-nums">{money(line.credit, { blankZero: true })}</TableCell>
                </TableRow>
              ))}
            </TableBody>
            <tfoot>
              <TableRow className={TOTAL_ROW}>
                <TableCell>{tSafe("accounting.journal.total", "Total")}</TableCell>
                <TableCell className="hidden md:table-cell" />
                <TableCell className="text-end tabular-nums">{money(debit)}</TableCell>
                <TableCell className="text-end tabular-nums">{money(credit)}</TableCell>
              </TableRow>
            </tfoot>
          </TableFrame>
          {journal.hiddenLines > 0 ? (
            <p className="pt-2 text-xs text-muted-foreground">
              {tSafe("accounting.journal.hiddenLines", "{count, plural, one {# line} other {# lines}} at branches you do not see", { count: journal.hiddenLines })}
            </p>
          ) : null}
        </CardContent>
      </Card>

      <JournalAttachments journalId={journal.id} initial={attachments} canEdit={canPost} />

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        onConfirm={() => void reverse()}
        loading={busy}
        title={tSafe("accounting.journal.reverseTitle", "Reverse {number}?", { number: journal.number })}
        description={tSafe(
          "accounting.journal.reverseBody",
          "A new journal with every debit and credit swapped, dated like this one (or the first open day, if its period is closed). Nothing is deleted.",
        )}
        confirmText={tSafe("accounting.journal.reverse", "Reverse")}
        cancelText={t("common.cancel")}
      />
    </PageShell>
  );
}

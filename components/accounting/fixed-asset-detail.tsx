"use client";

import { useState } from "react";
import { Ban } from "@/components/icons/i/ban";
import { Check } from "@/components/icons/i/check";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Pencil } from "@/components/icons/i/pencil";
import { Tag } from "@/components/icons/i/tag";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { StatusBadge } from "@/components/common/status-badge";
import { Fact, useAccountingLabels, useMoney } from "@/components/accounting/accounting-ui";
import { useFixedAssetStatus } from "@/components/accounting/fixed-assets";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { FixedAssetDetail, FixedAssetFormOptions } from "@/lib/accounting/fixed-assets";

type Dialogs = "rename" | "dispose" | "void" | null;

/**
 * One fixed asset: what it cost, its month-by-month schedule (each month
 * ticked once its journal is on the books), the journals it posted, and
 * what can still happen to it — renamed, sold or scrapped, voided.
 */
export function FixedAssetDetailView({ asset, options }: { asset: FixedAssetDetail; options: FixedAssetFormOptions | null }) {
  const { tSafe, accountName } = useAccountingLabels();
  const money = useMoney();
  const statusLabel = useFixedAssetStatus();
  const [open, setOpen] = useState<Dialogs>(null);
  const label = (account: { code: string; name: string; systemKey?: FixedAssetDetail["assetAccount"]["systemKey"] }) => `${account.code} · ${accountName(account)}`;
  const lifeYears = asset.usefulLifeMonths % 12 === 0 ? String(asset.usefulLifeMonths / 12) : (asset.usefulLifeMonths / 12).toFixed(1);
  // Sold or scrapped: the months from then on are never written off, so they are not listed.
  const schedule = asset.disposal ? asset.schedule.filter((row) => row.month < asset.disposal!.day.slice(0, 7)) : asset.schedule;

  return (
    <PageShell data-testid="fixed-asset-detail">
      <PageHeader
        title={asset.name}
        status={<Badge variant={asset.status === "active" ? "success" : "neutral"} dot>{statusLabel(asset.status)}</Badge>}
        description={`${asset.number}${asset.location ? ` · ${asset.location.name}` : ""}`}
        secondary={[
          asset.can.edit ? (
            <Button key="rename" variant="secondary" onClick={() => setOpen("rename")}>
              <Pencil className="me-1.5 h-4 w-4" />
              {tSafe("accounting.fixedAssets.rename", "Rename")}
            </Button>
          ) : undefined,
          asset.can.dispose && options ? (
            <Button key="dispose" variant="secondary" onClick={() => setOpen("dispose")}>
              <Tag className="me-1.5 h-4 w-4" />
              {tSafe("accounting.fixedAssets.dispose", "Sold or scrapped")}
            </Button>
          ) : undefined,
        ]}
        more={asset.can.void ? [{ key: "void", label: tSafe("accounting.fixedAssets.void", "Void"), icon: <Ban className="size-4" />, destructive: true, onSelect: () => setOpen("void") }] : undefined}
      />

      <StatStrip>
        <StatStripCell label={tSafe("accounting.fixedAssets.cost", "Cost")} value={money(asset.cost)} />
        <StatStripCell label={tSafe("accounting.fixedAssets.writtenOff", "Written off")} value={asset.status === "voided" ? "—" : money(asset.accumulated)} />
        <StatStripCell label={tSafe("accounting.fixedAssets.bookValue", "Book value")} value={asset.status === "active" ? money(asset.bookValue) : "—"} />
        <StatStripCell label={tSafe("accounting.fixedAssets.monthly", "Written off each month")} value={money(asset.monthly)} />
      </StatStrip>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("accounting.journal.details", "Details")}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 text-small sm:grid-cols-2 lg:grid-cols-4">
          <Fact label={tSafe("accounting.fixedAssets.acquired", "Acquired")} value={asset.acquiredDay} />
          <Fact
            label={tSafe("accounting.fixedAssets.life", "Useful life")}
            value={tSafe("accounting.fixedAssets.lifeValue", "{years} years ({months} months), {start} to {end}", {
              years: lifeYears,
              months: asset.usefulLifeMonths,
              start: asset.depreciationStart,
              end: asset.depreciationEnd ?? "—",
            })}
          />
          <Fact label={tSafe("accounting.fixedAssets.salvage", "Worth at the end")} value={money(asset.salvageValue)} />
          <Fact
            label={tSafe("accounting.fixedAssets.funding", "How it came")}
            value={asset.paidAccount ? tSafe("accounting.fixedAssets.paidWith", "Paid from {account}", { account: label(asset.paidAccount) }) : tSafe("accounting.fixedAssets.fundingExisting", "Already owned when the books began")}
          />
          <Fact label={tSafe("accounting.fixedAssets.assetAccount", "Asset account")} value={label(asset.assetAccount)} />
          {asset.createdBy ? <Fact label={tSafe("accounting.journal.postedBy", "Posted by")} value={asset.createdBy} /> : null}
          {asset.description ? <Fact label={tSafe("accounting.fixedAssets.descriptionLabel", "Notes (optional)")} value={asset.description} wide /> : null}
        </CardContent>
      </Card>

      {asset.disposal ? (
        <Card>
          <CardHeader>
            <CardTitle>{asset.disposal.proceeds > 0 ? tSafe("accounting.fixedAssets.sold", "Sold") : tSafe("accounting.fixedAssets.scrapped", "Scrapped")}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 text-small sm:grid-cols-2 lg:grid-cols-4">
            <Fact label={tSafe("accounting.journals.date", "Date")} value={asset.disposal.day} />
            <Fact label={tSafe("accounting.fixedAssets.proceeds", "Sold for")} value={money(asset.disposal.proceeds)} />
            <Fact
              label={asset.disposal.gain >= 0 ? tSafe("accounting.fixedAssets.gain", "Gain") : tSafe("accounting.fixedAssets.loss", "Loss")}
              value={money(Math.abs(asset.disposal.gain))}
            />
            {asset.disposal.account ? <Fact label={tSafe("accounting.fixedAssets.receivedInto", "Money went into")} value={label(asset.disposal.account)} /> : null}
            {asset.disposal.note ? <Fact label={tSafe("accounting.journals.memo", "Memo")} value={asset.disposal.note} wide /> : null}
          </CardContent>
        </Card>
      ) : null}

      {asset.voided ? (
        <Card>
          <CardHeader>
            <CardTitle>{tSafe("accounting.fixedAssets.statusVoided", "Voided")}</CardTitle>
            <CardDescription>
              {tSafe("accounting.fixedAssets.voidedBody", "{date}, {by}: {reason}. Every journal it posted is reversed.", {
                date: asset.voided.at.slice(0, 10),
                by: asset.voided.by ?? "",
                reason: asset.voided.reason,
              })}
            </CardDescription>
          </CardHeader>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("accounting.fixedAssets.schedule", "Depreciation schedule")}</CardTitle>
          <CardDescription>
            {tSafe("accounting.fixedAssets.scheduleHint", "Each month is written off once it is over, on its last day. A sold or scrapped asset is not written off from that month on.")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {/* TableFrame's border and rows in a scroll box of its own: the shared Table's wrapper
              would scroll the months' header away instead of keeping it in view. */}
          <div className="max-h-[480px] overflow-auto rounded-control border border-border">
            <table className="w-full caption-bottom text-small" data-testid="fixed-asset-schedule">
              <TableHeader className="sticky top-0 bg-card">
                <TableRow>
                  <TableHead>{tSafe("accounting.fixedAssets.month", "Month")}</TableHead>
                  <TableHead className="text-end">{tSafe("accounting.fixedAssets.amount", "Written off")}</TableHead>
                  <TableHead className="hidden text-end sm:table-cell">{tSafe("accounting.fixedAssets.accumulated", "So far")}</TableHead>
                  <TableHead className="text-end">{tSafe("accounting.fixedAssets.bookValue", "Book value")}</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {schedule.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="whitespace-normal py-3 text-small text-ink-3">
                      {tSafe("accounting.fixedAssets.nothingWrittenOff", "Nothing was written off before it was sold or scrapped.")}
                    </TableCell>
                  </TableRow>
                ) : null}
                {schedule.map((row) => (
                  <TableRow key={row.month}>
                    <TableCell className="tabular-nums">{row.month}</TableCell>
                    <TableCell className="text-end tabular-nums">{money(row.amount)}</TableCell>
                    <TableCell className="hidden text-end tabular-nums sm:table-cell">{money(row.accumulated)}</TableCell>
                    <TableCell className="text-end tabular-nums">{money(row.bookValue)}</TableCell>
                    <TableCell>
                      {row.posted ? <Check className="h-4 w-4 text-status-success-ink" aria-label={tSafe("accounting.fixedAssets.posted", "On the books")} /> : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("accounting.fixedAssets.journals", "Journals")}</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {asset.journals.length === 0 ? (
            <p className="px-6 pb-6 text-small text-ink-3">{tSafe("accounting.fixedAssets.noJournals", "Nothing on the books yet: it posts in a moment.")}</p>
          ) : (
            <ul className="divide-y divide-border border-t border-border">
              {asset.journals.map((journal) => (
                <li key={journal.id} className="flex items-center gap-3 px-6 py-2 text-small">
                  <span className="w-24 shrink-0 tabular-nums text-ink-3">{journal.day}</span>
                  <Link href={`/accounting/journals/${journal.id}`} className="shrink-0 font-mono text-caption text-action-ink hover:underline">
                    {journal.number}
                  </Link>
                  <span className="min-w-0 flex-1 truncate text-ink-3">{journal.memo}</span>
                  {journal.reversal ? <StatusBadge domain="journal" state="reversal" label={tSafe("accounting.journals.reversal", "Reversal")} /> : null}
                  <span className="shrink-0 tabular-nums">{money(journal.amount)}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <RenameDialog asset={asset} open={open === "rename"} onClose={() => setOpen(null)} />
      {options ? <DisposeDialog asset={asset} options={options} open={open === "dispose"} onClose={() => setOpen(null)} /> : null}
      <VoidDialog asset={asset} open={open === "void"} onClose={() => setOpen(null)} />
    </PageShell>
  );
}

function useAction(onDone: () => void) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const run = async (call: () => Promise<unknown>, success: string, failure: string) => {
    setBusy(true);
    try {
      await call();
      toast.success(success);
      onDone();
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, failure));
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

function RenameDialog({ asset, open, onClose }: { asset: FixedAssetDetail; open: boolean; onClose: () => void }) {
  const { t, tSafe } = useAccountingLabels();
  const [name, setName] = useState(asset.name);
  const [description, setDescription] = useState(asset.description ?? "");
  const { busy, run } = useAction(onClose);
  return (
    <Dialog open={open} onOpenChange={(next) => (next || busy ? null : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{tSafe("accounting.fixedAssets.rename", "Rename")}</DialogTitle>
          <DialogDescription>{tSafe("accounting.fixedAssets.renameHint", "What it cost and its life do not change here: void it and enter it again.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="rename-name" required>{tSafe("accounting.fixedAssets.name", "Name")}</Label>
            <Input id="rename-name" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} disabled={busy} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rename-description">{tSafe("accounting.fixedAssets.descriptionLabel", "Notes (optional)")}</Label>
            <Textarea id="rename-description" rows={2} maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)} disabled={busy} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            disabled={busy || !name.trim()}
            onClick={() =>
              void run(
                () => apiClient.patch(`/api/accounting/fixed-assets/${asset.id}`, { name: name.trim(), description: description.trim() || null }),
                tSafe("accounting.fixedAssets.saved", "Saved"),
                tSafe("accounting.fixedAssets.saveFailed", "The change was not saved"),
              )
            }
          >
            {busy ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DisposeDialog({ asset, options, open, onClose }: { asset: FixedAssetDetail; options: FixedAssetFormOptions; open: boolean; onClose: () => void }) {
  const { t, tSafe, accountName } = useAccountingLabels();
  const money = useMoney();
  const [day, setDay] = useState(options.today);
  const [proceeds, setProceeds] = useState<number | undefined>(0);
  const [accountId, setAccountId] = useState(options.moneyAccounts[0]?.id ?? "");
  const [note, setNote] = useState("");
  const { busy, run } = useAction(onClose);
  const inClosed = Boolean(options.closedThrough && day <= options.closedThrough);
  const tooEarly = day < asset.acquiredDay;
  // What it is worth in the books at the sale: the months before the sale's month written off (all over, as the sale is not after today).
  const writtenOff = asset.schedule.filter((row) => row.month < day.slice(0, 7)).at(-1)?.accumulated ?? 0;
  const gain = (proceeds ?? 0) - (asset.cost - writtenOff);
  const ready = !inClosed && !tooEarly && day <= options.today && ((proceeds ?? 0) === 0 || Boolean(accountId));
  return (
    <Dialog open={open} onOpenChange={(next) => (next || busy ? null : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{tSafe("accounting.fixedAssets.disposeTitle", "Sold or scrapped")}</DialogTitle>
          <DialogDescription>
            {tSafe("accounting.fixedAssets.disposeHint", "Its cost and what was written off leave the books; what it fetched against what it was still worth is a gain or a loss.")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="dispose-day">{tSafe("accounting.journals.date", "Date")}</Label>
            <DateField id="dispose-day" value={day} onChange={setDay} disabled={busy} invalid={inClosed || tooEarly} />
            {inClosed ? (
              <p className="text-xs text-destructive">{tSafe("accounting.manual.closedPeriod", "The books are closed through {day}: choose a later date.", { day: options.closedThrough ?? "" })}</p>
            ) : tooEarly ? (
              <p className="text-xs text-destructive">{tSafe("accounting.fixedAssets.beforeAcquired", "It was acquired on {day}", { day: asset.acquiredDay })}</p>
            ) : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="dispose-proceeds">{tSafe("accounting.fixedAssets.proceeds", "Sold for")}</Label>
            <NumberInput id="dispose-proceeds" value={proceeds} min={0} step={0.01} whenEmpty={0} onValueChange={setProceeds} disabled={busy} className="text-end" />
            <p className="text-xs text-muted-foreground">{tSafe("accounting.fixedAssets.proceedsHint", "0 when it was scrapped or given away.")}</p>
          </div>
          {(proceeds ?? 0) > 0 ? (
            <div className="space-y-1.5">
              <Label htmlFor="dispose-account">{tSafe("accounting.fixedAssets.receivedInto", "Money went into")}</Label>
              <NativeSelect id="dispose-account" value={accountId} onChange={(event) => setAccountId(event.target.value)} disabled={busy}>
                {options.moneyAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.code} · {accountName(account)}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="dispose-note">{tSafe("accounting.journals.memo", "Memo")}</Label>
            <Textarea id="dispose-note" rows={2} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} disabled={busy} />
          </div>
          <p className="text-sm">
            {gain >= 0
              ? tSafe("accounting.fixedAssets.gainPreview", "A gain of {amount}", { amount: money(gain) })
              : tSafe("accounting.fixedAssets.lossPreview", "A loss of {amount}", { amount: money(-gain) })}
          </p>
        </div>
        <DialogFooter>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            disabled={busy || !ready}
            onClick={() =>
              void run(
                () =>
                  apiClient.post(`/api/accounting/fixed-assets/${asset.id}/dispose`, {
                    day,
                    proceeds: proceeds ?? 0,
                    accountId: (proceeds ?? 0) > 0 ? accountId : null,
                    note: note.trim() || null,
                  }),
                tSafe("accounting.fixedAssets.disposed", "{number} is off the books", { number: asset.number }),
                tSafe("accounting.fixedAssets.disposeFailed", "The sale was not recorded"),
              )
            }
          >
            {busy ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("accounting.fixedAssets.disposeConfirm", "Record it")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function VoidDialog({ asset, open, onClose }: { asset: FixedAssetDetail; open: boolean; onClose: () => void }) {
  const { t, tSafe } = useAccountingLabels();
  const [reason, setReason] = useState("");
  const { busy, run } = useAction(onClose);
  return (
    <Dialog open={open} onOpenChange={(next) => (next || busy ? null : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{tSafe("accounting.fixedAssets.voidTitle", "Void {number}?", { number: asset.number })}</DialogTitle>
          <DialogDescription>
            {tSafe("accounting.fixedAssets.voidHint", "For an asset entered by mistake: every journal it posted is reversed on its own date. Nothing is deleted. Enter it again if it was only typed wrong.")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="void-reason" required>{tSafe("accounting.fixedAssets.voidReason", "Why")}</Label>
          <Textarea id="void-reason" rows={2} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} disabled={busy} />
        </div>
        <DialogFooter>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="destructive"
            disabled={busy || !reason.trim()}
            onClick={() =>
              void run(
                () => apiClient.post(`/api/accounting/fixed-assets/${asset.id}/void`, { reason: reason.trim() }),
                tSafe("accounting.fixedAssets.voided", "{number} was voided", { number: asset.number }),
                tSafe("accounting.fixedAssets.voidFailed", "The asset was not voided"),
              )
            }
          >
            {busy ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("accounting.fixedAssets.void", "Void")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

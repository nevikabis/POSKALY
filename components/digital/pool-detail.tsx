"use client";

import { IconTile } from "@/components/common/icon-tile";
import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CircleAlert } from "@/components/icons/filled/circle-alert";
import { CircleCheck } from "@/components/icons/filled/circle-check";
import { KeyRound } from "@/components/icons/i/key-round";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { EmptyState } from "@/components/common/empty-state";
import { RecordHeader } from "@/components/common/record-header";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { StatusMark } from "@/components/patterns/status-mark";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { getPool, listCodes, listImports, updatePool, voidCodes, type CodeState } from "./digital-client";
import { ImportCodesDialog } from "./import-dialog";
import { ErrorView, LoadingRows, PAGE_CLASS } from "./parts";
import { CODE_STATES, CODE_STATE_WORDS } from "./statuses";
import { formatDay, formatWhen, useLoad } from "./use-load";

const POOL_PILLS = {
  low: { family: "warning", icon: CircleAlert, labelKey: "cg3Dg.pool.low" },
  stocked: { family: "success", icon: CircleCheck, labelKey: "cg3Dg.pool.inStock" },
} as const;

/**
 * DG3 (pool) A code pool (`/products/digital/pools/[id]`), archetype A2: the pool's name with "Low on codes" or "In stock", a
 * strip (available, sold in 30 days, revoked, expiring in 30 days) and tabs Codes, Imports and History. A code is shown masked
 * ("ABCD…7Q2X") and never revealed: codes are sealed on arrival and staff resend from the fulfilment log. Selecting available
 * codes offers "Void". Primary "Import codes" (DG4). Needs `digital.manage` (`canManage`: Import, Void, Rename).
 */
export function PoolDetail({ poolId, canManage }: { poolId: string; canManage: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [pool, reloadPool] = useLoad(() => getPool(poolId), [poolId], tSafe("cg3Dg.errorTitle", "Could not load this"));
  const [status, setStatus] = useState<"" | CodeState>("");
  const [codes, reloadCodes] = useLoad(() => listCodes(poolId, status ? { status } : {}), [poolId, status], tSafe("cg3Dg.errorTitle", "Could not load this"));
  const [imports, reloadImports] = useLoad(() => listImports(poolId), [poolId], tSafe("cg3Dg.errorTitle", "Could not load this"));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [importOpen, setImportOpen] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("codes");

  const refresh = () => {
    reloadPool();
    reloadCodes();
    reloadImports();
    setPicked(new Set());
  };

  if (pool.state === "loading") return <div className={PAGE_CLASS}><LoadingRows rows={5} /></div>;
  if (pool.state === "error") return <div className={PAGE_CLASS}><ErrorView message={pool.message} onRetry={reloadPool} title={pool.status === 404 ? tSafe("cg3Dg.pool.notFound", "This pool was not found") : undefined} /></div>;
  const data = pool.data;
  const rows = codes.state === "ready" ? codes.data.items : [];
  const counts = codes.state === "ready" ? codes.data.statusCounts : {};
  const allCount = Object.values(counts).reduce((sum, value) => sum + value, 0);
  const pickable = rows.filter((row) => row.status === "available");

  const doVoid = async () => {
    setBusy(true);
    try {
      const result = await voidCodes(poolId, [...picked]);
      toast.success(tSafe("cg3Dg.pool.voided", "{n} codes voided", { n: result.voided }));
      setVoidOpen(false);
      refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("cg3Dg.pool.voidFailed", "The codes were not voided")));
    } finally {
      setBusy(false);
    }
  };

  const rename = async () => {
    setBusy(true);
    try {
      await updatePool(poolId, { name: newName.trim() });
      setRenameOpen(false);
      reloadPool();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("cg3Dg.pool.renameFailed", "The pool was not renamed")));
    } finally {
      setBusy(false);
    }
  };

  const used = data.usedBy.length === 0 ? "" : data.usedBy.length === 1 ? tSafe("cg3Dg.pool.usedBy", "Used by {name}", { name: data.usedBy[0]!.name }) : tSafe("cg3Dg.pool.usedByMore", "Used by {name} and {n} more", { name: data.usedBy[0]!.name, n: data.usedBy.length - 1 });

  return (
    <div className={PAGE_CLASS} data-testid="pool-detail">
      <RecordHeader
        thumb={<IconTile icon={<KeyRound aria-hidden />} size="lg" className="size-14 rounded-card" />}
        title={data.name}
        status={<StatusMark entry={data.isLow ? POOL_PILLS.low : POOL_PILLS.stocked} label={data.isLow ? tSafe("cg3Dg.pool.low", "Low on codes") : tSafe("cg3Dg.pool.inStock", "In stock")} />}
        meta={used}
        primary={canManage ? <Button onClick={() => setImportOpen(true)} data-testid="pool-import">{tSafe("cg3Dg.pool.import", "Import codes")}</Button> : undefined}
        more={
          canManage ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" aria-label={tSafe("cg3Dg.more", "More")}>
                  <MoreHorizontal className="size-4" aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => { setNewName(data.name); setRenameOpen(true); }}>{tSafe("cg3Dg.pool.rename", "Rename")}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : undefined
        }
      >
        <StatStrip>
          <StatStripCell label={tSafe("cg3Dg.strip.available", "Available")} value={data.available} hint={tSafe("cg3Dg.strip.alertAt", "alert at {n}", { n: data.lowAlertAt })} strong />
          <StatStripCell label={tSafe("cg3Dg.strip.sold30", "Sold, 30 days")} value={data.soldThirtyDays} />
          <StatStripCell label={tSafe("cg3Dg.strip.revoked", "Revoked")} value={data.revoked} />
          <StatStripCell label={tSafe("cg3Dg.strip.expiring", "Expiring in 30 days")} value={data.expiringThirtyDays} />
        </StatStrip>
      </RecordHeader>

      <Tabs value={tab} onValueChange={setTab}>
        <UnderlineTabsList>
          <UnderlineTabsTrigger value="codes">{tSafe("cg3Dg.pool.tabCodes", "Codes")}</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="imports">{tSafe("cg3Dg.pool.tabImports", "Imports")}</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="history">{tSafe("cg3Dg.pool.tabHistory", "History")}</UnderlineTabsTrigger>
        </UnderlineTabsList>

        <TabsContent value="codes" className="space-y-4 pt-4">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label={tSafe("cg3Dg.pool.filter", "Filter by status")}>
            {([["", tSafe("cg3Dg.pool.all", "All"), allCount], ...(Object.keys(CODE_STATES) as CodeState[]).map((key) => [key, tSafe(CODE_STATES[key].labelKey, CODE_STATE_WORDS[key]), counts[key] ?? 0] as const)] as const).map(([key, label, count]) => (
              <Button key={key || "all"} type="button" size="sm" variant={status === key ? "secondary" : "outline"} aria-pressed={status === key} onClick={() => { setStatus(key as "" | CodeState); setPicked(new Set()); }}>
                {label} <span className="ms-1 tabular-nums text-ink-3">{count}</span>
              </Button>
            ))}
            {canManage && picked.size > 0 ? (
              <Button type="button" size="sm" variant="outline" className="ms-auto" onClick={() => setVoidOpen(true)} data-testid="pool-void">
                {tSafe("cg3Dg.pool.void", "Void {n}", { n: picked.size })}
              </Button>
            ) : null}
          </div>
          {codes.state === "loading" ? (
            <LoadingRows />
          ) : codes.state === "error" ? (
            <ErrorView message={codes.message} onRetry={reloadCodes} />
          ) : rows.length === 0 ? (
            <EmptyState kind="empty" icon={<KeyRound />} title={tSafe("cg3Dg.pool.noCodes", "No codes in this pool")} description={tSafe("cg3Dg.pool.noCodesHelp", "Import a file of codes from your supplier. They are sealed as soon as they arrive.")} primary={canManage ? <Button onClick={() => setImportOpen(true)}>{tSafe("cg3Dg.pool.import", "Import codes")}</Button> : undefined} />
          ) : (
            <TableFrame tableClassName="min-w-[760px]">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    {canManage ? <Checkbox aria-label={tSafe("cg3Dg.pool.selectAll", "Select all available")} checked={pickable.length > 0 && picked.size === pickable.length} onCheckedChange={(checked) => setPicked(checked ? new Set(pickable.map((row) => row.id)) : new Set())} /> : null}
                  </TableHead>
                  <TableHead>{tSafe("cg3Dg.col.code", "Code")}</TableHead>
                  <TableHead>{tSafe("cg3Dg.col.status", "Status")}</TableHead>
                  <TableHead>{tSafe("cg3Dg.col.expires", "Expires")}</TableHead>
                  <TableHead>{tSafe("cg3Dg.col.sale", "Sale")}</TableHead>
                  <TableHead>{tSafe("cg3Dg.col.customer", "Customer")}</TableHead>
                  <TableHead>{tSafe("cg3Dg.col.import", "Import")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.id} className="h-10">
                    <TableCell>
                      {canManage && row.status === "available" ? (
                        <Checkbox
                          aria-label={tSafe("cg3Dg.pool.select", "Select {code}", { code: row.mask })}
                          checked={picked.has(row.id)}
                          onCheckedChange={(checked) =>
                            setPicked((current) => {
                              const next = new Set(current);
                              if (checked) next.add(row.id);
                              else next.delete(row.id);
                              return next;
                            })
                          }
                        />
                      ) : null}
                    </TableCell>
                    <TableCell className="font-mono text-small">{row.mask}</TableCell>
                    <TableCell>
                      <StatusMark entry={CODE_STATES[row.status]} label={tSafe(CODE_STATES[row.status].labelKey, CODE_STATE_WORDS[row.status])} />
                    </TableCell>
                    <TableCell className="text-small text-ink-2">{row.expiresOn ? formatDay(row.expiresOn, locale) : "–"}</TableCell>
                    <TableCell className="text-small">{row.saleId && row.saleNumber ? <Link href={`/sales/${row.saleId}`} className="underline-offset-4 hover:underline">{row.saleNumber}</Link> : "–"}</TableCell>
                    <TableCell className="text-small text-ink-2">{row.customerName ?? "–"}</TableCell>
                    <TableCell className="text-small text-ink-2">{row.batchRef ?? "–"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </TableFrame>
          )}
        </TabsContent>

        <TabsContent value="imports" className="pt-4">
          {imports.state === "loading" ? (
            <LoadingRows rows={3} />
          ) : imports.state === "error" ? (
            <ErrorView message={imports.message} onRetry={reloadImports} />
          ) : imports.data.items.length === 0 ? (
            <EmptyState kind="empty" icon={<KeyRound />} title={tSafe("cg3Dg.pool.noImports", "Nothing imported yet")} />
          ) : (
            <TableFrame tableClassName="min-w-[560px]">
              <TableHeader>
                <TableRow>
                  <TableHead>{tSafe("cg3Dg.col.date", "Date")}</TableHead>
                  <TableHead>{tSafe("cg3Dg.col.file", "File")}</TableHead>
                  <TableHead className="text-end">{tSafe("cg3Dg.col.added", "Added")}</TableHead>
                  <TableHead className="text-end">{tSafe("cg3Dg.col.skipped", "Skipped")}</TableHead>
                  <TableHead>{tSafe("cg3Dg.col.by", "By")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {imports.data.items.map((entry) => (
                  <TableRow key={entry.id}>
                    <TableCell className="text-small">{formatWhen(entry.at, locale)}</TableCell>
                    <TableCell className="text-small">{entry.fileName ?? "–"}{entry.batchRef ? <span className="ms-2 text-ink-3">{entry.batchRef}</span> : null}</TableCell>
                    <TableCell className="text-end tabular-nums">{entry.added}</TableCell>
                    <TableCell className="text-end tabular-nums">{entry.skipped}</TableCell>
                    <TableCell className="text-small text-ink-2">{entry.byName ?? "–"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </TableFrame>
          )}
        </TabsContent>

        <TabsContent value="history" className="pt-4">
          <p className="text-small text-ink-2">{tSafe("cg3Dg.pool.historyHelp", "Every delivery of a code from this pool is in the fulfilment log.")}</p>
          <Button asChild variant="outline" className="mt-3">
            <Link href="/products/digital/fulfilments">{tSafe("cg3Dg.openLog", "Open fulfilment log")}</Link>
          </Button>
        </TabsContent>
      </Tabs>

      <ImportCodesDialog open={importOpen} onOpenChange={setImportOpen} poolId={poolId} poolName={data.name} onDone={refresh} />

      <Dialog open={voidOpen} onOpenChange={setVoidOpen}>
        <DialogContent className="max-w-[400px]">
          <DialogHeader>
            <DialogTitle>{tSafe("cg3Dg.pool.voidTitle", "Void {n} codes?", { n: picked.size })}</DialogTitle>
            <DialogDescription>{tSafe("cg3Dg.pool.voidHelp", "A voided code is never sold. This cannot be undone.")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setVoidOpen(false)}>{tSafe("cg3Dg.cancel", "Cancel")}</Button>
            <Button variant="destructive" onClick={() => void doVoid()} disabled={busy}>{tSafe("cg3Dg.pool.voidConfirm", "Void codes")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent className="max-w-[520px]">
          <DialogHeader>
            <DialogTitle>{tSafe("cg3Dg.pool.rename", "Rename")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="rename-pool">{tSafe("cg3Dg.poolName", "Name")}</Label>
            <Input id="rename-pool" value={newName} maxLength={120} onChange={(event) => setNewName(event.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenameOpen(false)}>{tSafe("cg3Dg.cancel", "Cancel")}</Button>
            <Button onClick={() => void rename()} disabled={busy || !newName.trim()}>{tSafe("cg3Dg.save", "Save")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

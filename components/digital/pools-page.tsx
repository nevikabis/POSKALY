"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CircleAlert } from "@/components/icons/filled/circle-alert";
import { KeyRound } from "@/components/icons/i/key-round";
import { Plus } from "@/components/icons/i/plus";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast-notification";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { TableFrame } from "@/components/common/table-frame";
import { StatusMark } from "@/components/patterns/status-mark";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import { createPool, listPools } from "./digital-client";
import { DigitalTabs, ErrorView, LoadingRows, PAGE_CLASS } from "./parts";
import { formatWhen, useLoad } from "./use-load";

/** The "Low" mark of a pool at or under its alert (warning: icon and word). */
const LOW = { family: "warning", icon: CircleAlert, labelKey: "cg3Dg.low" } as const;

/**
 * DG3 (list) Code pools (Products -> Digital goods -> Code pools), archetype A1 and a tab of DG1: the sealed stocks of codes.
 * Columns: pool, the products that use it, available (with the "Low" mark under the alert), sold, revoked, last import.
 * "New pool" is a small dialog (name, low alert). Needs `digital.manage` (`canManage` hides "New pool" for a read-only person).
 */
export function PoolsPage({ canManage }: { canManage: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const router = useRouter();
  const [load, reload] = useLoad(() => listPools(), [], tSafe("cg3Dg.errorTitle", "Could not load this"));
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [alertAt, setAlertAt] = useState("20");
  const [busy, setBusy] = useState(false);
  const rows = load.state === "ready" ? load.data.items : [];
  const lowCount = rows.filter((pool) => pool.isLow).length;

  const create = async () => {
    setBusy(true);
    try {
      const pool = await createPool({ name: name.trim(), lowAlertAt: Math.max(0, Number(alertAt) || 0) });
      setOpen(false);
      setName("");
      toast.success(tSafe("cg3Dg.poolMade", "Pool made"));
      router.push(`/products/digital/pools/${pool.id}`);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("cg3Dg.poolFailed", "The pool was not made")));
    } finally {
      setBusy(false);
    }
  };

  const primary = canManage ? (
    <Button onClick={() => setOpen(true)} data-testid="pool-new">
      <Plus className="me-1.5 size-4" aria-hidden />
      {tSafe("cg3Dg.newPoolButton", "New pool")}
    </Button>
  ) : undefined;

  return (
    <div className={PAGE_CLASS} data-testid="pools-page">
      <PageHeader title={tSafe("cg3Dg.title", "Digital goods")} description={tSafe("cg3Dg.description", "Codes, downloads and top-ups delivered after a sale.")} primary={primary} />
      <DigitalTabs active="pools" lowPools={lowCount} />
      {load.state === "loading" ? (
        <LoadingRows />
      ) : load.state === "error" ? (
        <ErrorView message={load.message} onRetry={reload} />
      ) : rows.length === 0 ? (
        <EmptyState kind="empty" icon={<KeyRound />} title={tSafe("cg3Dg.noPools", "No code pools yet")} description={tSafe("cg3Dg.noPoolsHelp", "Make a pool, then import the codes your supplier gave you.")} primary={primary} />
      ) : (
        <TableFrame tableClassName="min-w-[760px]">
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("cg3Dg.col.pool", "Pool")}</TableHead>
              <TableHead>{tSafe("cg3Dg.col.usedBy", "Used by")}</TableHead>
              <TableHead className="text-end">{tSafe("cg3Dg.col.available", "Available")}</TableHead>
              <TableHead className="text-end">{tSafe("cg3Dg.col.sold", "Sold")}</TableHead>
              <TableHead className="text-end">{tSafe("cg3Dg.col.revoked", "Revoked")}</TableHead>
              <TableHead>{tSafe("cg3Dg.col.lastImport", "Last import")}</TableHead>
              <TableHead className="w-24">
                <span className="sr-only">{tSafe("cg3Dg.col.actions", "Actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((pool) => (
              <TableRow key={pool.id} className="cursor-pointer" onClick={() => router.push(`/products/digital/pools/${pool.id}`)} data-testid={`pool-row-${pool.id}`}>
                <TableCell className="font-medium">{pool.name}</TableCell>
                <TableCell className="text-small text-ink-2">{pool.usedBy.length === 0 ? "–" : pool.usedBy.length === 1 ? pool.usedBy[0]!.name : tSafe("cg3Dg.usedByMore", "{name} and {n} more", { name: pool.usedBy[0]!.name, n: pool.usedBy.length - 1 })}</TableCell>
                <TableCell className={cn("text-end tabular-nums", pool.isLow && "text-status-warning-ink")}>
                  <span className="inline-flex items-center justify-end gap-2">
                    {pool.available}
                    {pool.isLow ? <StatusMark entry={LOW} look="dot" label={tSafe("cg3Dg.low", "Low")} /> : null}
                  </span>
                </TableCell>
                <TableCell className="text-end tabular-nums">{pool.sold}</TableCell>
                <TableCell className="text-end tabular-nums">{pool.revoked}</TableCell>
                <TableCell className="text-small text-ink-2">{pool.lastImportAt ? formatWhen(pool.lastImportAt, locale, false) : "–"}</TableCell>
                <TableCell className="text-end">
                  <Button variant="ghost" size="sm" asChild className="text-ink-2 hover:text-foreground">
                    <Link href={`/products/digital/pools/${pool.id}`} onClick={(event) => event.stopPropagation()}>
                      {tSafe("cg3Dg.openAction", "Open")}
                    </Link>
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[520px]">
          <DialogHeader>
            <DialogTitle>{tSafe("cg3Dg.newPoolTitle", "New pool")}</DialogTitle>
            <DialogDescription>{tSafe("cg3Dg.newPoolHelp", "A pool holds the codes of one kind of product.")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="pool-name">{tSafe("cg3Dg.poolName", "Name")}</Label>
              <Input id="pool-name" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} autoFocus />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pool-alert">{tSafe("cg3Dg.lowAlertAt", "Low alert at")}</Label>
              <Input id="pool-alert" type="number" inputMode="numeric" min={0} value={alertAt} onChange={(event) => setAlertAt(event.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {tSafe("cg3Dg.cancel", "Cancel")}
            </Button>
            <Button onClick={() => void create()} disabled={busy || !name.trim()}>
              {tSafe("cg3Dg.makePool", "Make pool")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Plus } from "@/components/icons/i/plus";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DateCell } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Tabs } from "@/components/ui/tabs";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { TableFrame } from "@/components/common/table-frame";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import type { WarrantyClaimRow } from "@/lib/warranty/page-data";
import { ClaimStatusBadge, useFaultyLabel, WarrantyBadge, type ClaimStatus } from "./warranty-ui";

const OPEN: readonly ClaimStatus[] = ["received", "with_supplier", "repaired", "rejected"];
type Tab = "open" | "closed" | "all";

/** posify-cloud (CG-44, D-497): Inventory → Warranty claims, newest first, open ones first in view. */
export function WarrantyList({ rows, canCreate }: { rows: WarrantyClaimRow[]; canCreate: boolean }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const faultyLabel = useFaultyLabel();
  const [tab, setTab] = useState<Tab>("open");
  const [search, setSearch] = useState("");
  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return rows
      .filter((row) => (tab === "all" ? true : tab === "open" ? OPEN.includes(row.status) : !OPEN.includes(row.status)))
      .filter((row) => !needle || [row.number, row.itemName, row.customerName ?? "", row.serial ?? ""].some((value) => value.toLowerCase().includes(needle)));
  }, [rows, tab, search]);
  const count = (which: Tab) => rows.filter((row) => (which === "all" ? true : which === "open" ? OPEN.includes(row.status) : !OPEN.includes(row.status))).length;

  return (
    <div className="space-y-4" data-testid="warranty-list">
      <PageHeader
        title={tSafe("inventory.warranty.title", "Warranty claims")}
        count={rows.length}
        description={tSafe("inventory.warranty.description", "Units customers bring back: in warranty or not, sent to the supplier, repaired, replaced, refunded or rejected.")}
        primary={
          canCreate ? (
            <Button asChild>
              <Link href="/inventory/warranty/new">
                <Plus className="me-1.5 h-4 w-4" />
                {tSafe("inventory.warranty.new", "New claim")}
              </Link>
            </Button>
          ) : null
        }
      />
      <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
        <UnderlineTabsList>
          {(["open", "closed", "all"] as const).map((id) => (
            <UnderlineTabsTrigger key={id} value={id} count={count(id)}>
              {id === "all" ? t("common.all") : id === "open" ? tSafe("inventory.warranty.tabs.open", "Open") : tSafe("inventory.warranty.tabs.closed", "Closed")}
            </UnderlineTabsTrigger>
          ))}
        </UnderlineTabsList>
      </Tabs>
      <Input
        className="h-9 w-full sm:max-w-xs"
        value={search}
        placeholder={tSafe("inventory.warranty.search", "Claim, item, customer or serial")}
        aria-label={tSafe("inventory.warranty.search", "Claim, item, customer or serial")}
        onChange={(event) => setSearch(event.target.value)}
      />
      {shown.length === 0 ? (
        <Card>
          <EmptyState
            kind={search.trim() ? "filtered" : "empty"}
            icon={<ShieldCheck className="size-5" />}
            size="sm"
            title={tSafe("inventory.warranty.empty", "No warranty claims here")}
          />
        </Card>
      ) : (
        <TableFrame tableClassName="min-w-[760px]">
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("reports.columns.claim", "Claim")}</TableHead>
              <TableHead>{tSafe("reports.columns.item", "Item")}</TableHead>
              <TableHead>{tSafe("reports.columns.customer", "Customer")}</TableHead>
              <TableHead>{tSafe("reports.columns.branch", "Branch")}</TableHead>
              <TableHead>{tSafe("reports.columns.inWarranty", "Warranty")}</TableHead>
              <TableHead>{t("common.status")}</TableHead>
              <TableHead className="w-20">
                <span className="sr-only">{t("common.actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((row) => (
              <TableRow key={row.id} className="cursor-pointer" data-testid="warranty-row" onClick={() => router.push(`/inventory/warranty/${row.id}`)}>
                <TableCell>
                  <Link href={`/inventory/warranty/${row.id}`} className="font-mono text-sm font-medium underline-offset-4 hover:underline">
                    {row.number}
                  </Link>
                  <p className="text-caption text-ink-3">
                    <DateCell date={row.createdAt} format="medium" />
                  </p>
                </TableCell>
                <TableCell>
                  <div className="text-sm">{row.itemName}</div>
                  {row.serial ? <div className="font-mono text-caption text-ink-3">{row.serial}</div> : null}
                </TableCell>
                <TableCell className="text-sm">{row.customerName ?? "—"}</TableCell>
                <TableCell className="text-sm">{row.location.name}</TableCell>
                <TableCell>
                  <WarrantyBadge inWarranty={row.inWarranty} />
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap items-center gap-1">
                    <ClaimStatusBadge status={row.status} look="cell" />
                    {row.faultyState ? <span className="text-caption text-ink-3">{faultyLabel(row.faultyState)}</span> : null}
                  </div>
                </TableCell>
                {/* B4: the way in is a word that is always there, not only a row that happens to be a link. */}
                <TableCell className="text-end">
                  <Button variant="ghost" size="sm" asChild className="text-ink-2 hover:text-foreground">
                    <Link href={`/inventory/warranty/${row.id}`} onClick={(event) => event.stopPropagation()}>
                      {tSafe("inventory.warranty.openClaim", "Open")}
                    </Link>
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      )}
    </div>
  );
}

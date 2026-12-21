"use client";

import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { FileSignature } from "@/components/icons/i/file-signature";
import { Plus } from "@/components/icons/i/plus";
import { Search } from "@/components/icons/i/search";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Tabs } from "@/components/ui/tabs";
import { DateCell } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { TableFrame } from "@/components/common/table-frame";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { ContractStatusBadge, formatDay, useContractDates, useContractStatusLabel, type ContractListRow, type ContractStatus } from "./contract-ui";

type Tab = ContractStatus | "live";
const TABS: readonly Tab[] = ["live", "draft", "active", "expired", "archived"];
const inTab = (row: ContractListRow, tab: Tab) => (tab === "live" ? row.status !== "archived" : row.status === tab);

/**
 * Customers → Contracts (CG-43, D-496): the business's contract price lists, the latest changed first; "All" leaves
 * the archived ones out, as the server's `live` does.
 */
export function ContractList({ rows, canWrite }: { rows: ContractListRow[]; canWrite: boolean }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const locale = useLocale();
  const router = useRouter();
  const statusLabel = useContractStatusLabel();
  const dates = useContractDates();
  const [tab, setTab] = useState<Tab>("live");
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();
  const shown = useMemo(() => rows.filter((row) => inTab(row, tab) && (!needle || row.name.toLowerCase().includes(needle))), [rows, tab, needle]);
  const tabLabel = (id: Tab) => (id === "live" ? t("common.all") : statusLabel(id));

  return (
    <div className="space-y-4" data-testid="contract-list">
      <PageHeader
        title={tSafe("customers.contracts.title", "Contracts")}
        description={tSafe(
          "customers.contracts.description",
          "Agreed prices for chosen customers: a price or a percent off per item, between dates. An active contract's price wins over the group's and the branch's at the till and in the back office.",
        )}
        primary={
          canWrite ? (
            <Button asChild>
              <Link href="/customers/contracts/new">
                <Plus className="me-1.5 h-4 w-4" />
                {tSafe("customers.contracts.create", "New contract")}
              </Link>
            </Button>
          ) : null
        }
      />
      <Tabs value={tab} onValueChange={(next) => setTab(next as Tab)}>
        <UnderlineTabsList>
          {TABS.map((id) => (
            <UnderlineTabsTrigger key={id} value={id} count={rows.filter((row) => inTab(row, id)).length} data-testid={`contract-tab-${id}`}>
              {tabLabel(id)}
            </UnderlineTabsTrigger>
          ))}
        </UnderlineTabsList>
      </Tabs>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <Input value={search} onChange={(event) => setSearch(event.target.value)} className="ps-9" placeholder={tSafe("customers.contracts.search", "Search contracts")} aria-label={tSafe("customers.contracts.search", "Search contracts")} />
        </div>
      </div>
      {shown.length === 0 ? (
        <EmptyState kind="empty" icon={<FileSignature />} title={tSafe("customers.contracts.empty", "No contracts yet")} />
      ) : (
        <TableFrame tableClassName="min-w-[720px]">
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("customers.contracts.columns.name", "Contract")}</TableHead>
              <TableHead>{t("common.status")}</TableHead>
              <TableHead className="text-end">{tSafe("customers.contracts.columns.lines", "Lines")}</TableHead>
              <TableHead className="text-end">{tSafe("customers.contracts.columns.customers", "Customers")}</TableHead>
              <TableHead>{tSafe("customers.contracts.columns.valid", "Valid")}</TableHead>
              <TableHead>{tSafe("customers.contracts.columns.updated", "Changed")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((row) => (
              <TableRow key={row.id} className="cursor-pointer" onClick={() => router.push(`/customers/contracts/${row.id}`)} data-testid={`contract-row-${row.id}`}>
                <TableCell>
                  <Link href={`/customers/contracts/${row.id}`} className="text-sm font-medium underline-offset-4 hover:underline">
                    {row.name}
                  </Link>
                </TableCell>
                <TableCell>
                  <ContractStatusBadge status={row.status} />
                </TableCell>
                <TableCell className="text-end text-sm tabular-nums">{row.lines}</TableCell>
                <TableCell className="text-end text-sm tabular-nums">{row.customers}</TableCell>
                <TableCell className="text-sm">{dates(row.validFrom, row.validTo, (day) => formatDay(day, locale))}</TableCell>
                <TableCell className="text-sm">
                  <DateCell date={row.updatedAt} format="medium" />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      )}
    </div>
  );
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FileText } from "@/components/icons/i/file-text";
import { Plus } from "@/components/icons/i/plus";
import { Search } from "@/components/icons/i/search";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { TableFrame } from "@/components/common/table-frame";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { StatusMark } from "@/components/patterns/status-mark";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { frequencyWord, num, useSay } from "./format";
import { listApplications, type ApplicationRow } from "./installments-client";
import { GatedBody, LicenceBanner, useInstallmentGate } from "./licence-gate";
import { LoadError, PageFrame } from "./parts";
import { INSTALLMENT_APPLICATION_STATES, INSTALLMENT_APPLICATION_WORDS } from "./statuses";

type Tab = "waiting" | "drafts" | "approved" | "declined" | "all";
type Load = { state: "loading" } | { state: "error"; message: string; status?: number } | { state: "ready" };

/**
 * IN8 Applications (`/installments/applications`, A1): requests to buy on installments that need checks, documents or approval
 * before they become contracts. Approvers land on "Waiting for approval". A draft opens the wizard (IN9) at its step, a
 * submitted one the decision page (IN10). Needs `installments.view`; "New application" `installments.sell`.
 */
export function ApplicationsPage({ canSell, canApprove }: { canSell: boolean; canApprove: boolean }) {
  const say = useSay();
  const router = useRouter();
  const fp = useCurrencyFormatter();
  const gate = useInstallmentGate();
  const [tab, setTab] = useState<Tab>(canApprove ? "waiting" : "all");
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [items, setItems] = useState<ApplicationRow[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [cursor, setCursor] = useState<string | null>(null);
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setDebounced(search), 250);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [search]);

  const read = useCallback(
    (more: string | null) => {
      if (!more) setLoad((current) => (current.state === "ready" ? current : { state: "loading" }));
      listApplications({ tab, ...(debounced.trim() ? { search: debounced.trim() } : {}), ...(more ? { cursor: more } : {}) })
        .then((page) => {
          setItems((current) => (more ? [...current, ...page.items] : page.items));
          setCounts(page.counts);
          setCursor(page.nextCursor);
          setLoad({ state: "ready" });
        })
        .catch((error) => setLoad({ state: "error", message: describeApiError(error, ""), ...(error?.status ? { status: error.status as number } : {}) }));
    },
    [tab, debounced],
  );
  useEffect(() => read(null), [read]);

  const open = (row: ApplicationRow) => router.push(row.status === "draft" ? `/installments/applications/new?id=${row.id}` : `/installments/applications/${row.id}`);
  const newButton = canSell && gate.licenceOpen ? <Button asChild><Link href="/installments/applications/new"><Plus className="me-1.5 size-4" aria-hidden />{say("contracts.new", "New application")}</Link></Button> : undefined;
  const filtered = Boolean(debounced.trim());

  return (
    <PageFrame width={1480} testid="installment-applications">
      <PageHeader title={`${say("apps.title", "Applications")}${counts.all !== undefined ? ` ${counts.all}` : ""}`} description={say("apps.line", "Requests to buy on installments, before they become contracts.")} primary={newButton} />
      <LicenceBanner licence={gate.licence} />
      <GatedBody gate={gate}>
        <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
          <UnderlineTabsList>
            <UnderlineTabsTrigger value="waiting" count={counts.waiting}>{say("apps.tabs.waiting", "Waiting for approval")}</UnderlineTabsTrigger>
            <UnderlineTabsTrigger value="drafts" count={counts.drafts}>{say("apps.tabs.drafts", "Drafts")}</UnderlineTabsTrigger>
            <UnderlineTabsTrigger value="approved" count={counts.approved}>{say("apps.tabs.approved", "Approved")}</UnderlineTabsTrigger>
            <UnderlineTabsTrigger value="declined" count={counts.declined}>{say("apps.tabs.declined", "Declined")}</UnderlineTabsTrigger>
            <UnderlineTabsTrigger value="all" count={counts.all}>{say("apps.tabs.all", "All")}</UnderlineTabsTrigger>
          </UnderlineTabsList>
        </Tabs>
        <div className="relative max-w-sm">
          <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <Input className="ps-9" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={say("apps.search", "Search by application, customer or phone")} aria-label={say("apps.search", "Search by application, customer or phone")} />
        </div>
        {load.state === "error" ? (
          <LoadError message={load.message} {...(load.status !== undefined ? { status: load.status } : {})} onRetry={() => read(null)} what={say("apps.what", "applications")} />
        ) : load.state === "loading" ? (
          <div className="space-y-2" aria-busy="true">{[0, 1, 2, 3, 4].map((row) => <Skeleton key={row} className="h-11 w-full" />)}</div>
        ) : items.length === 0 ? (
          filtered ? (
            <EmptyState kind="filtered" icon={<Search />} title={say("apps.noMatch", "No applications match this search")} primary={<Button variant="outline" onClick={() => setSearch("")}>{say("clearFilters", "Clear filters")}</Button>} />
          ) : (
            <EmptyState kind="empty" icon={<FileText />} title={say("apps.empty", "No applications yet")} description={say("apps.emptyHelp", "Applications start when a customer wants to buy on installments and the plan needs approval or documents.")} primary={newButton} />
          )
        ) : (
          <>
            <TableFrame tableClassName="min-w-[900px]">
              <TableHeader>
                <TableRow>
                  <TableHead>{say("apps.col.application", "Application")}</TableHead>
                  <TableHead>{say("col.customer", "Customer")}</TableHead>
                  <TableHead>{say("apps.col.goods", "Goods")}</TableHead>
                  <TableHead>{say("col.plan", "Plan")}</TableHead>
                  <TableHead>{say("apps.col.checks", "Checks")}</TableHead>
                  <TableHead>{say("col.status", "Status")}</TableHead>
                  <TableHead>{say("apps.col.madeBy", "Made by")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((row) => (
                  <TableRow key={row.id} className="cursor-pointer" onClick={() => open(row)} data-testid="application-row">
                    <TableCell><span className="block font-mono text-small">{row.number}</span><span className="block text-small text-ink-3">{new Date(row.createdAt).toLocaleDateString()}</span></TableCell>
                    <TableCell>{row.customerName ?? "–"}{row.customerPhone ? <span className="block text-small text-ink-3">{row.customerPhone}</span> : null}</TableCell>
                    <TableCell className="max-w-[240px]"><span className="block truncate">{row.goodsLabel ?? "–"}</span><span className="block text-small text-ink-3 tabular-nums">{fp(num(row.goodsTotal))}</span></TableCell>
                    <TableCell>{row.plan ? frequencyWord(say, row.plan.frequency, row.plan.count) : "–"}</TableCell>
                    <TableCell>
                      {row.status === "draft" ? <span className="text-ink-3">–</span> : row.checksPassed ? (
                        <span className="inline-flex items-center gap-1.5 text-small"><span aria-hidden className="size-2 rounded-full bg-status-success" />{say("apps.checksPassed", "All checks passed")}</span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-small"><span aria-hidden className="size-2 rounded-full bg-status-warning" />{say("apps.checksFlagged", "{n} check flagged", { n: row.flagged })}</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <StatusMark entry={INSTALLMENT_APPLICATION_STATES[row.status]} look="cell" label={say(`status.${row.status}`, INSTALLMENT_APPLICATION_WORDS[row.status])} />
                      {row.contractNumber && row.contractId ? <Link href={`/installments/${row.contractId}`} className="ms-2 font-mono text-small underline-offset-4 hover:underline" onClick={(event) => event.stopPropagation()}>{row.contractNumber}</Link> : null}
                    </TableCell>
                    <TableCell>{row.madeBy ?? "–"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </TableFrame>
            {cursor ? <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => read(cursor)}>{say("loadMore", "Load more")}</Button></div> : null}
          </>
        )}
      </GatedBody>
    </PageFrame>
  );
}

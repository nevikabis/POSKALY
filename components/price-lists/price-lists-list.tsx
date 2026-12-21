"use client";

import { useEffect, useMemo, useState } from "react";
import { useLocale } from "next-intl";
import { Download } from "@/components/icons/i/download";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Plus } from "@/components/icons/i/plus";
import { Tags } from "@/components/icons/i/tags";
import Link from "@/components/language/link";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { Tabs } from "@/components/restaurant/ui/tabs";
import { EmptyState } from "@/components/common/empty-state";
import { IconTile } from "@/components/common/icon-tile";
import { Button } from "@/components/restaurant/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { KIND_ICON, KINDS } from "./kind";
import { ErrorBlock, TableSkeleton } from "./pl-blocks";
import { dayText, minuteText, num, pl, query, type Page, type PriceListCounts, type PriceListRow, type PriceListState } from "./pl-api";
import { usePlText } from "./pl-text";
import { PriceListStatusMark } from "./status";
import { usePlList } from "./use-pl-list";

type Tab = "all" | PriceListState;
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "Fri 16:00–18:00" for a timed list (second line of the Valid column). */
export function windowsText(row: Pick<PriceListRow, "windows">): string {
  return row.windows
    .map((window) => {
      const days = window.days.length === 7 ? "" : window.days.length === 5 && window.days.every((day) => day <= 5) ? "Mon–Fri" : window.days.map((day) => WEEKDAYS[day - 1]).join(", ");
      return `${days ? `${days} ` : ""}${minuteText(window.from)}–${minuteText(window.to === 1440 ? 1439 : window.to)}`;
    })
    .join(" · ");
}

/**
 * CG3 W3-T12 (COM-PL1, A1): every price list, which are live now, and open one. The page guard checked
 * `price_lists.view`; New and the row actions need `price_lists.manage`.
 */
export function PriceListsList({ canManage }: { canManage: boolean }) {
  const pt = usePlText();
  const locale = useLocale();
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("all");
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [kind, setKind] = useState("");
  const [currency, setCurrency] = useState("");
  const [appliesTo, setAppliesTo] = useState("");
  const [explainer, setExplainer] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const path = `/api/v1/price-lists${query({ tab, search: term, kind, currency, limit: 200 })}`;
  const { status, data, message, retry } = usePlList<Page<PriceListRow> & { counts: PriceListCounts }>(path);
  const [counts, setCounts] = useState<PriceListCounts>({ all: 0, active: 0, scheduled: 0, expired: 0, off: 0 });
  useEffect(() => {
    if (data?.counts) setCounts(data.counts);
  }, [data]);

  const rows = useMemo(() => {
    const items = data?.items ?? [];
    if (!appliesTo) return items;
    return items.filter((row) => {
      if (appliesTo === "customers") return row.appliesTo.customers > 0;
      if (appliesTo === "groups") return row.appliesTo.groups > 0;
      if (appliesTo === "branches") return row.appliesTo.branches > 0;
      return row.appliesTo.channels.includes(appliesTo as never);
    });
  }, [data, appliesTo]);
  const currencies = useMemo(() => [...new Set((data?.items ?? []).map((row) => row.currency))].sort(), [data]);
  const filtered = tab !== "all" || term !== "" || kind !== "" || currency !== "" || appliesTo !== "";

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: "all", label: pt("lists.tabAll", "All") },
    { id: "active", label: pt("status.active", "Active") },
    { id: "scheduled", label: pt("status.scheduled", "Scheduled") },
    { id: "expired", label: pt("status.expired", "Expired") },
    { id: "off", label: pt("status.off", "Off") },
  ];
  const kindWords: Record<string, string> = {
    retail: pt("kind.retail", "Retail"),
    wholesale: pt("kind.wholesale", "Wholesale"),
    member: pt("kind.member", "Member"),
    branch: pt("kind.branch", "Branch"),
    promotion: pt("kind.promotion", "Promotion"),
    currency: pt("kind.currency", "Currency"),
  };
  const channelWords: Record<string, string> = {
    pos: pt("channel.pos", "Till"),
    portal: pt("channel.portalShort", "Portal"),
    b2b: pt("channel.b2b", "B2B portal"),
    online: pt("channel.online", "Online orders"),
  };

  const appliesText = (row: PriceListRow) => {
    const parts = [
      row.appliesTo.groups ? pt("lists.groups", "{n} groups", { n: row.appliesTo.groups }) : null,
      row.appliesTo.customers ? pt("lists.customers", "{n} customers", { n: row.appliesTo.customers }) : null,
      ...row.appliesTo.channels.map((channel) => channelWords[channel] ?? channel),
      row.appliesTo.branches ? pt("lists.branches", "{n} branches", { n: row.appliesTo.branches }) : null,
    ].filter(Boolean) as string[];
    return parts.length ? parts.join(" · ") : pt("lists.nobody", "No one yet");
  };
  const validText = (row: PriceListRow) => (row.validFrom || row.validTo ? `${row.validFrom ? dayText(row.validFrom, locale) : "…"} – ${row.validTo ? dayText(row.validTo, locale, true) : pt("lists.noEnd", "No end date")}` : pt("lists.always", "Always"));
  const ruleText = (row: PriceListRow) => (row.rulePercentOff && num(row.rulePercentOff) > 0 ? pt("lists.baseMinus", "Base −{percent}%", { percent: num(row.rulePercentOff) }) : null);

  const act = async (row: PriceListRow, action: "duplicate" | "status") => {
    try {
      if (action === "duplicate") {
        const copy = await pl<{ id: string }>(`/api/v1/price-lists/${row.id}/duplicate`, { method: "POST", body: {} });
        toast.success(pt("lists.duplicated", "Price list copied"));
        router.push(`/products/price-lists/${copy.id}`);
      } else {
        await pl(`/api/v1/price-lists/${row.id}/status`, { method: "POST", body: { status: row.status === "off" ? "active" : "off" } });
        retry();
      }
    } catch (error) {
      toast.error(describeApiError(error, pt("common.saveFailed", "This was not saved.")));
    }
  };

  const exportCsv = () => {
    const header = ["Name", "Kind", "Currency", "Valid", "Products", "Status"];
    const lines = rows.map((row) => [row.name, row.kind, row.currency, validText(row), String(row.products), row.state]);
    const text = [header, ...lines].map((line) => line.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "price-lists.csv";
    link.click();
    URL.revokeObjectURL(url);
  };

  const newButton = canManage ? (
    <Button asChild>
      <Link href="/products/price-lists/new">
        <Plus aria-hidden className="size-4" />
        {pt("lists.new", "New price list")}
      </Link>
    </Button>
  ) : undefined;

  return (
    <PageShell data-testid="price-lists">
      <PageHeader
        title={pt("lists.title", "Price lists")}
        count={counts.all || undefined}
        description={pt("lists.subtitle", "Special prices for customers, groups, channels and branches.")}
        more={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="secondary" size="icon" aria-label={pt("common.more", "More actions")}>
                <MoreHorizontal aria-hidden className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={exportCsv} disabled={rows.length === 0}>
                <Download aria-hidden className="size-4" />
                {pt("lists.exportCsv", "Export CSV")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
        primary={newButton}
      />
      <Tabs value={tab} onValueChange={(next) => setTab(next as Tab)}>
        <UnderlineTabsList aria-label={pt("lists.title", "Price lists")}>
          {tabs.map((entry) => (
            <UnderlineTabsTrigger key={entry.id} value={entry.id} count={counts[entry.id]}>
              {entry.label}
            </UnderlineTabsTrigger>
          ))}
        </UnderlineTabsList>
      </Tabs>
      <div className="flex flex-wrap items-center gap-3">
        <Input className="max-w-xs" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={pt("lists.search", "Search price lists")} aria-label={pt("lists.search", "Search price lists")} />
        <div className="w-40">
          <NativeSelect aria-label={pt("lists.kind", "Kind")} value={kind} onChange={(event) => setKind(event.target.value)}>
            <option value="">{pt("lists.anyKind", "Any kind")}</option>
            {KINDS.map((value) => (
              <option key={value} value={value}>
                {kindWords[value]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="w-36">
          <NativeSelect aria-label={pt("lists.currency", "Currency")} value={currency} onChange={(event) => setCurrency(event.target.value)}>
            <option value="">{pt("lists.anyCurrency", "Any currency")}</option>
            {currencies.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="w-44">
          <NativeSelect aria-label={pt("lists.appliesTo", "Applies to")} value={appliesTo} onChange={(event) => setAppliesTo(event.target.value)}>
            <option value="">{pt("lists.appliesAny", "Applies to anyone")}</option>
            <option value="customers">{pt("lists.appliesCustomers", "Customers")}</option>
            <option value="groups">{pt("lists.appliesGroups", "Customer groups")}</option>
            <option value="branches">{pt("lists.appliesBranches", "Branches")}</option>
            {(Object.keys(channelWords) as string[]).map((channel) => (
              <option key={channel} value={channel}>
                {channelWords[channel]}
              </option>
            ))}
          </NativeSelect>
        </div>
      </div>

      {status === "loading" && !data ? <TableSkeleton /> : null}
      {status === "error" ? <ErrorBlock message={message} onRetry={retry} title={pt("lists.loadFailed", "Could not load price lists")} /> : null}
      {data && rows.length === 0 && status !== "error" ? (
        filtered ? (
          <EmptyState
            kind="filtered"
            icon={<Tags aria-hidden />}
            title={pt("lists.noMatch", "No price lists match these filters")}
            primary={
              <Button
                variant="secondary"
                onClick={() => {
                  setTab("all");
                  setSearch("");
                  setKind("");
                  setCurrency("");
                  setAppliesTo("");
                }}
              >
                {pt("common.clearFilters", "Clear filters")}
              </Button>
            }
          />
        ) : (
          <EmptyState
            kind="empty"
            icon={<Tags aria-hidden />}
            title={pt("lists.emptyTitle", "Price lists you create show here")}
            description={pt("lists.emptyBody", "Give trade buyers, members or a branch their own prices.")}
            primary={newButton}
            secondary={
              <Button variant="secondary" onClick={() => setExplainer(true)}>
                {pt("lists.howChosen", "How prices are chosen")}
              </Button>
            }
          />
        )
      ) : null}
      {rows.length > 0 ? (
        <div className="overflow-hidden rounded-card border border-border bg-card shadow-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{pt("lists.col.name", "Name")}</TableHead>
                <TableHead className="hidden lg:table-cell">{pt("lists.kind", "Kind")}</TableHead>
                <TableHead className="hidden sm:table-cell">{pt("lists.currency", "Currency")}</TableHead>
                <TableHead className="hidden lg:table-cell">{pt("lists.appliesTo", "Applies to")}</TableHead>
                <TableHead className="hidden md:table-cell">{pt("lists.col.valid", "Valid")}</TableHead>
                <TableHead className="hidden text-end sm:table-cell">{pt("lists.col.products", "Products")}</TableHead>
                <TableHead>{pt("lists.col.status", "Status")}</TableHead>
                <TableHead className="w-10">
                  <span className="sr-only">{pt("common.more", "More actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const Icon = KIND_ICON[row.kind];
                const rule = ruleText(row);
                const timed = windowsText(row);
                return (
                  <TableRow key={row.id} className="h-11 cursor-pointer" onClick={() => router.push(`/products/price-lists/${row.id}`)} data-testid="price-list-row">
                    <TableCell>
                      <div className="flex items-center gap-3">
                        <IconTile icon={<Icon aria-hidden />} size="sm" />
                        <div className="min-w-0">
                          <Link href={`/products/price-lists/${row.id}`} className="block truncate text-body font-medium text-ink hover:underline" onClick={(event) => event.stopPropagation()}>
                            {row.name}
                          </Link>
                          <div className="truncate text-caption text-ink-3">{rule ?? <span className="sm:hidden">{`${kindWords[row.kind]} · ${row.currency}`}</span>}</div>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="hidden text-small text-ink-2 lg:table-cell">{kindWords[row.kind]}</TableCell>
                    <TableCell className="hidden font-mono text-small text-ink-2 sm:table-cell">{row.currency}</TableCell>
                    <TableCell className="hidden max-w-[220px] truncate text-small text-ink-2 lg:table-cell" title={appliesText(row)}>
                      {appliesText(row)}
                    </TableCell>
                    <TableCell className="hidden text-small text-ink-2 md:table-cell">
                      <div>{validText(row)}</div>
                      {timed ? <div className="text-caption text-ink-3">{timed}</div> : null}
                    </TableCell>
                    <TableCell className="hidden text-end tabular-nums sm:table-cell">{row.products}</TableCell>
                    <TableCell>
                      <PriceListStatusMark state={row.state} />
                    </TableCell>
                    <TableCell onClick={(event) => event.stopPropagation()}>
                      {canManage ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="quiet" size="icon" aria-label={pt("common.more", "More actions")}>
                              <MoreHorizontal aria-hidden className="size-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => void act(row, "duplicate")}>{pt("lists.duplicate", "Duplicate")}</DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => void act(row, "status")}>{row.status === "off" ? pt("lists.turnOn", "Turn on") : pt("lists.turnOff", "Turn off")}</DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      ) : null}

      <Dialog open={explainer} onOpenChange={setExplainer}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>{pt("lists.howChosen", "How prices are chosen")}</DialogTitle>
            <DialogDescription>{pt("lists.howChosenIntro", "The till and the back office take the first price that applies, in this order.")}</DialogDescription>
          </DialogHeader>
          <WinOrder />
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}

/** The numbered "which price wins" order (COM-PL4): read-only, shared by the explainer and the Assigned to tab. */
export function WinOrder() {
  const pt = usePlText();
  const steps = [
    pt("win.contract", "The customer's contract price"),
    pt("win.customer", "The customer's own list"),
    pt("win.group", "Their group's list"),
    pt("win.channel", "The channel's list"),
    pt("win.branch", "The branch's list"),
    pt("win.base", "Base price"),
  ];
  return (
    <div>
      <ol className="flex flex-col gap-2 text-body">
        {steps.map((step, index) => (
          <li key={step} className="flex items-center gap-3">
            <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-caption font-medium tabular-nums text-ink-2">
              {index + 1}
            </span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
      <p className="mt-3 text-small text-ink-2">{pt("win.promotion", "Then the best promotion applies on top.")}</p>
    </div>
  );
}

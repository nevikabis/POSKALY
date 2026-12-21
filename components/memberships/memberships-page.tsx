"use client";

import { IconTile } from "@/components/common/icon-tile";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { BadgeCheck } from "@/components/icons/i/badge-check";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Plus } from "@/components/icons/i/plus";
import { Search } from "@/components/icons/i/search";
import { Send } from "@/components/icons/i/send";
import { Ticket } from "@/components/icons/i/ticket";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { EmptyState } from "@/components/common/empty-state";
import { OptionCard, OptionCardGroup } from "@/components/common/option-card";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { TableFrame } from "@/components/common/table-frame";
import { StatusMark } from "@/components/patterns/status-mark";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { listHoldings, listPlans, remindHoldings, type Holding, type MembershipPlan, type PlanKind } from "@/lib/memberships/memberships-client";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { cn } from "@/lib/utils";
import { formatDay, leftPercent, num, relativeDay, daysUntil } from "./memberships-format";
import { HOLDING_STATES, HOLDING_STATE_WORDS } from "./states";

type TabId = "plans" | "holders" | "ending";
type Load<T> = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; data: T };

/**
 * SV24 Memberships and packages (Customers → Memberships and packages), archetype A1 with three underline tabs: the plans the
 * shop sells, the customers who hold them, and the holdings ending within 30 days (with a bulk "Send reminder"). Read with
 * `memberships.view`; plans, extend, pause, cancel and reminders need `memberships.manage` (`canManage`). Every part has its
 * loading, error, empty and filtered state; at phone width the tables become stacked cards.
 */
export function MembershipsPage({ canManage }: { canManage: boolean }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const locale = useLocale();
  const router = useRouter();
  const fp = useCurrencyFormatter();
  // Gym & Club fixes (D17, D20): `?tab=ending` (the dashboard's "Plans ending this week", the morning digest) opens Ending soon.
  const [tab, setTab] = useState<TabId>("plans");
  useEffect(() => {
    const asked = new URLSearchParams(window.location.search).get("tab");
    if (asked === "ending" || asked === "holders") setTab(asked);
  }, []);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<"" | PlanKind>("");
  const [status, setStatus] = useState("");
  const [plans, setPlans] = useState<Load<MembershipPlan[]>>({ state: "loading" });
  const [holders, setHolders] = useState<Load<{ items: Holding[]; endingSoon: number }>>({ state: "loading" });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [newOpen, setNewOpen] = useState(false);
  const [newKind, setNewKind] = useState<PlanKind>("package");
  const [reminding, setReminding] = useState(false);
  const [endingCount, setEndingCount] = useState(0);

  const loadPlans = useCallback(() => {
    setPlans({ state: "loading" });
    listPlans({ ...(kind ? { kind } : {}), ...(status === "on_sale" || status === "off_sale" ? { status } : {}), ...(search.trim() ? { search: search.trim() } : {}) })
      .then((page) => setPlans({ state: "ready", data: page.items }))
      .catch((error) => setPlans({ state: "error", message: describeApiError(error, tSafe("cg3Memberships.loadFailed", "Could not load this")) }));
  }, [kind, status, search, tSafe]);

  const loadHolders = useCallback(
    (ending: boolean) => {
      setHolders({ state: "loading" });
      listHoldings({ tab: ending ? "ending_soon" : "holders", ...(kind ? { kind } : {}), ...(!ending && status ? { status } : {}), ...(search.trim() ? { search: search.trim() } : {}) })
        .then((page) => {
          setHolders({ state: "ready", data: { items: page.items, endingSoon: page.endingSoon } });
          setEndingCount(page.endingSoon);
          setPicked(new Set());
        })
        .catch((error) => setHolders({ state: "error", message: describeApiError(error, tSafe("cg3Memberships.loadFailed", "Could not load this")) }));
    },
    [kind, status, search, tSafe],
  );

  useEffect(() => {
    const timer = setTimeout(() => (tab === "plans" ? loadPlans() : loadHolders(tab === "ending")), 200);
    return () => clearTimeout(timer);
  }, [tab, loadPlans, loadHolders]);

  const filtered = Boolean(search.trim() || kind || status);
  const clearFilters = () => {
    setSearch("");
    setKind("");
    setStatus("");
  };

  const sendReminders = async () => {
    setReminding(true);
    try {
      const { queued, skipped } = await remindHoldings([...picked]);
      // P3D (D-672): the reminders are queued (the notice sender sends them), and why any were not.
      const why = [
        skipped.noContact ? tSafe("cg3Memberships.remindSkippedNoContact", "{n} with no phone, email or Telegram", { n: skipped.noContact }) : null,
        skipped.switchedOff ? tSafe("cg3Memberships.remindSkippedOff", "{n} because the ending soon notice is switched off", { n: skipped.switchedOff }) : null,
        skipped.remindedToday ? tSafe("cg3Memberships.remindSkippedToday", "{n} reminded already today", { n: skipped.remindedToday }) : null,
        skipped.notActive ? tSafe("cg3Memberships.remindSkippedInactive", "{n} not active", { n: skipped.notActive }) : null,
      ].filter((part): part is string => Boolean(part));
      const sent = tSafe("cg3Memberships.remindQueued", "{n} reminders queued", { n: queued });
      if (why.length === 0) toast.success(sent);
      else (queued > 0 ? toast.warning : toast.error)(`${sent}. ${tSafe("cg3Memberships.remindSkipped", "Not sent: {why}.", { why: why.join(", ") })}`);
      loadHolders(true);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("cg3Memberships.remindFailed", "The reminders were not sent")));
    } finally {
      setReminding(false);
    }
  };

  const toolbar = (
    <div className="flex flex-wrap items-center gap-2" data-testid="memberships-toolbar">
      <div className="relative w-full sm:w-72">
        <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
        <Input value={search} onChange={(event) => setSearch(event.target.value)} className="ps-9" placeholder={tSafe("cg3Memberships.search", "Search plans and customers")} aria-label={tSafe("cg3Memberships.search", "Search plans and customers")} />
      </div>
      <NativeSelect value={kind} onChange={(event) => setKind(event.target.value as "" | PlanKind)} aria-label={tSafe("cg3Memberships.kind", "Kind")} className="w-40">
        <option value="">{tSafe("cg3Memberships.allKinds", "All kinds")}</option>
        <option value="package">{tSafe("cg3Memberships.package", "Package")}</option>
        <option value="membership">{tSafe("cg3Memberships.membership", "Membership")}</option>
      </NativeSelect>
      {tab !== "ending" ? (
        <NativeSelect value={status} onChange={(event) => setStatus(event.target.value)} aria-label={tSafe("cg3Memberships.status.label", "Status")} className="w-44">
          <option value="">{tSafe("cg3Memberships.allStatuses", "Any status")}</option>
          {tab === "plans" ? (
            <>
              <option value="on_sale">{tSafe("cg3Memberships.onSale", "On sale")}</option>
              <option value="off_sale">{tSafe("cg3Memberships.notOnSale", "Not on sale")}</option>
            </>
          ) : (
            <>
              <option value="active">{HOLDING_STATE_WORDS.active}</option>
              <option value="paused">{HOLDING_STATE_WORDS.paused}</option>
              <option value="used_up">{HOLDING_STATE_WORDS.used_up}</option>
              <option value="expired">{HOLDING_STATE_WORDS.expired}</option>
              <option value="cancelled">{HOLDING_STATE_WORDS.cancelled}</option>
            </>
          )}
        </NativeSelect>
      ) : null}
    </div>
  );

  const errorView = (message: string, retry: () => void) => (
    <EmptyState kind="error" title={tSafe("cg3Memberships.errorTitle", "Could not load this")} description={message} onRetry={retry} retryLabel={tSafe("cg3Memberships.retry", "Try again")} />
  );

  const loadingView = (
    <div className="space-y-2" aria-busy="true" data-testid="memberships-loading">
      {[0, 1, 2, 3, 4].map((row) => (
        <Skeleton key={row} className="h-11 w-full" />
      ))}
    </div>
  );

  const planRows = plans.state === "ready" ? plans.data : [];
  const holderRows = holders.state === "ready" ? holders.data.items : [];

  return (
    <PageShell data-testid="memberships-page">
      <PageHeader
        title={tSafe("cg3Memberships.title", "Memberships")}
        description={tSafe("cg3Memberships.description", "Sell visits ahead or member prices. Customers use them at the till and when they book.")}
        primary={
          canManage ? (
            <Button onClick={() => setNewOpen(true)} data-testid="memberships-new">
              <Plus className="me-1.5 size-4" aria-hidden />
              {tSafe("cg3Memberships.newPlan", "New plan")}
            </Button>
          ) : undefined
        }
      />

      <Tabs value={tab} onValueChange={(value) => setTab(value as TabId)}>
        <UnderlineTabsList>
          <UnderlineTabsTrigger value="plans">{tSafe("cg3Memberships.tabs.plans", "Plans")}</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="holders">{tSafe("cg3Memberships.tabs.holders", "Holders")}</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="ending" count={endingCount}>
            {tSafe("cg3Memberships.tabs.ending", "Ending soon")}
          </UnderlineTabsTrigger>
        </UnderlineTabsList>
      </Tabs>

      {toolbar}

      {tab === "plans" ? (
        plans.state === "loading" ? (
          loadingView
        ) : plans.state === "error" ? (
          errorView(plans.message, loadPlans)
        ) : planRows.length === 0 ? (
          filtered ? (
            <EmptyState kind="filtered" icon={<Search />} title={tSafe("cg3Memberships.noMatch", "Nothing matches")} primary={<Button variant="outline" onClick={clearFilters}>{tSafe("cg3Memberships.clearFilters", "Clear filters")}</Button>} />
          ) : (
            <EmptyState
              kind="empty"
              icon={<BadgeCheck />}
              title={tSafe("cg3Memberships.noPlans", "No plans yet")}
              description={tSafe("cg3Memberships.noPlansHelp", "Sell a 10-visit package or a monthly membership.")}
              primary={canManage ? <Button onClick={() => setNewOpen(true)}>{tSafe("cg3Memberships.newPlan", "New plan")}</Button> : undefined}
            />
          )
        ) : (
          <TableFrame tableClassName="min-w-[860px]">
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("cg3Memberships.col.plan", "Plan")}</TableHead>
                <TableHead className="text-end">{tSafe("cg3Memberships.col.price", "Price")}</TableHead>
                <TableHead>{tSafe("cg3Memberships.col.lasts", "Lasts")}</TableHead>
                <TableHead>{tSafe("cg3Memberships.col.gives", "Gives")}</TableHead>
                <TableHead className="text-end">{tSafe("cg3Memberships.col.holders", "Holders")}</TableHead>
                <TableHead className="text-end">{tSafe("cg3Memberships.col.soldMonth", "Sold this month")}</TableHead>
                <TableHead>{tSafe("cg3Memberships.col.status", "Status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {planRows.map((plan) => (
                <TableRow key={plan.id} className="cursor-pointer" onClick={() => router.push(`/customers/memberships/plans/${plan.id}`)} data-testid={`plan-row-${plan.id}`}>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <IconTile icon={plan.kind === "package" ? <Ticket /> : <BadgeCheck />} size="sm" />
                      <div className="min-w-0">
                        <Link href={`/customers/memberships/plans/${plan.id}`} className="block truncate text-body font-medium text-ink underline-offset-4 hover:underline" onClick={(event) => event.stopPropagation()}>
                          {plan.name}
                        </Link>
                        <span className="text-caption text-ink-3">{planSubtitle(plan, tSafe)}</span>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="text-end tabular-nums">{fp(num(plan.price))}</TableCell>
                  <TableCell className="text-small text-ink-2">{plan.kind === "package" ? (plan.validMonths ? tSafe("cg3Memberships.months", "{n, plural, one {# month} other {# months}}", { n: plan.validMonths }) : tSafe("cg3Memberships.never", "Never expires")) : tSafe("cg3Memberships.months", "{n, plural, one {# month} other {# months}}", { n: plan.lengthMonths ?? 1 })}</TableCell>
                  <TableCell className="text-small text-ink-2">{plansGive(plan, tSafe)}</TableCell>
                  <TableCell className="text-end tabular-nums">{plan.holders}</TableCell>
                  <TableCell className="text-end tabular-nums">{fp(num(plan.soldThisMonth))}</TableCell>
                  <TableCell>
                    <span className="inline-flex items-center gap-1.5 text-caption font-medium text-ink-2">
                      <span aria-hidden className={cn("size-2 rounded-full", plan.isOnSale ? "bg-status-success" : "bg-status-neutral")} />
                      {plan.isOnSale ? tSafe("cg3Memberships.onSale", "On sale") : tSafe("cg3Memberships.notOnSale", "Not on sale")}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </TableFrame>
        )
      ) : holders.state === "loading" ? (
        loadingView
      ) : holders.state === "error" ? (
        errorView(holders.message, () => loadHolders(tab === "ending"))
      ) : holderRows.length === 0 ? (
        filtered ? (
          <EmptyState kind="filtered" icon={<Search />} title={tSafe("cg3Memberships.noMatch", "Nothing matches")} primary={<Button variant="outline" onClick={clearFilters}>{tSafe("cg3Memberships.clearFilters", "Clear filters")}</Button>} />
        ) : (
          <EmptyState
            kind="empty"
            icon={<BadgeCheck />}
            title={tab === "ending" ? tSafe("cg3Memberships.noEnding", "Nothing ends in the next 30 days") : tSafe("cg3Memberships.noHolders", "No one holds a plan yet")}
            description={tab === "ending" ? undefined : tSafe("cg3Memberships.noHoldersHelp", "A customer holds a plan once a sale of it is completed.")}
          />
        )
      ) : (
        <div className="space-y-3">
          {tab === "ending" && canManage ? (
            <div className="flex items-center justify-between gap-3">
              <span className="text-small text-ink-2">{tSafe("cg3Memberships.selected", "{n} selected", { n: picked.size })}</span>
              <Button variant="outline" size="sm" disabled={picked.size === 0 || reminding} onClick={sendReminders} data-testid="memberships-remind">
                <Send className="me-1.5 size-4" aria-hidden />
                {tSafe("cg3Memberships.sendReminder", "Send reminder")}
              </Button>
            </div>
          ) : null}
          <TableFrame tableClassName="min-w-[900px]">
            <TableHeader>
              <TableRow>
                {tab === "ending" && canManage ? <TableHead className="w-10" /> : null}
                <TableHead>{tSafe("cg3Memberships.col.customer", "Customer")}</TableHead>
                <TableHead>{tSafe("cg3Memberships.col.plan", "Plan")}</TableHead>
                <TableHead>{tSafe("cg3Memberships.col.left", "Left")}</TableHead>
                <TableHead>{tSafe("cg3Memberships.col.started", "Started")}</TableHead>
                <TableHead>{tSafe("cg3Memberships.col.ends", "Ends")}</TableHead>
                <TableHead>{tSafe("cg3Memberships.col.status", "Status")}</TableHead>
                {canManage ? <TableHead className="w-10" /> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {holderRows.map((holding) => {
                const soon = holding.endsOn !== null && holding.status === "active" && daysUntil(holding.endsOn) < 14;
                return (
                  <TableRow key={holding.id} className="cursor-pointer" onClick={() => router.push(`/customers/memberships/held/${holding.id}`)} data-testid={`holding-row-${holding.id}`}>
                    {tab === "ending" && canManage ? (
                      <TableCell onClick={(event) => event.stopPropagation()}>
                        <Checkbox
                          checked={picked.has(holding.id)}
                          aria-label={tSafe("cg3Memberships.pick", "Select {name}", { name: holding.customerName })}
                          onCheckedChange={(checked) =>
                            setPicked((current) => {
                              const next = new Set(current);
                              if (checked) next.add(holding.id);
                              else next.delete(holding.id);
                              return next;
                            })
                          }
                        />
                      </TableCell>
                    ) : null}
                    <TableCell className="text-body font-medium text-ink">{holding.customerName}</TableCell>
                    <TableCell className="text-small text-ink-2">{holding.planName}</TableCell>
                    <TableCell>
                      {holding.kind === "package" ? (
                        <div className="flex flex-col gap-1">
                          <span className="text-small tabular-nums">{tSafe("cg3Memberships.leftOf", "{left} of {total}", { left: holding.left, total: holding.total })}</span>
                          <span className="block h-1 w-12 overflow-hidden rounded-full bg-muted" aria-hidden>
                            <span className="block h-full bg-action" style={{ width: `${leftPercent(holding.left, holding.total)}%` }} />
                          </span>
                        </div>
                      ) : (
                        <span className="text-small text-ink-3">–</span>
                      )}
                    </TableCell>
                    <TableCell className="text-small text-ink-2">{formatDay(holding.startsOn, locale)}</TableCell>
                    <TableCell className={cn("text-small", soon ? "text-status-warning-ink" : "text-ink-2")}>
                      {/* Gym & Club fixes (C14): a cancelled holding ends nowhere: it says so, not "in 30 days". */}
                      {holding.status === "cancelled" ? tSafe("cg3Memberships.status.cancelled", "Cancelled") : holding.endsOn ? relativeDay(holding.endsOn, locale) : tSafe("cg3Memberships.never", "Never expires")}
                    </TableCell>
                    <TableCell>
                      <StatusMark entry={HOLDING_STATES[holding.state]} look="cell" label={tSafe(HOLDING_STATES[holding.state].labelKey, HOLDING_STATE_WORDS[holding.state])} />
                    </TableCell>
                    {canManage ? (
                      <TableCell onClick={(event) => event.stopPropagation()}>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon" aria-label={tSafe("cg3Memberships.rowActions", "Actions for {name}", { name: holding.customerName })}>
                              <MoreHorizontal className="size-4" aria-hidden />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => router.push(`/customers/memberships/held/${holding.id}?action=extend`)}>{tSafe("cg3Memberships.extend", "Extend")}</DropdownMenuItem>
                            {holding.kind === "membership" ? <DropdownMenuItem onSelect={() => router.push(`/customers/memberships/held/${holding.id}?action=${holding.status === "paused" ? "resume" : "pause"}`)}>{holding.status === "paused" ? tSafe("cg3Memberships.resume", "Resume") : tSafe("cg3Memberships.pause", "Pause")}</DropdownMenuItem> : null}
                            <DropdownMenuItem onSelect={() => router.push(`/customers/memberships/held/${holding.id}?action=cancel`)}>{tSafe("cg3Memberships.cancel", "Cancel")}</DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              })}
            </TableBody>
          </TableFrame>
        </div>
      )}

      <Dialog open={newOpen} onOpenChange={setNewOpen}>
        <DialogContent className="max-w-[400px]">
          <DialogHeader>
            <DialogTitle>{tSafe("cg3Memberships.newPlan", "New plan")}</DialogTitle>
            <DialogDescription>{tSafe("cg3Memberships.newPlanHelp", "Choose what the customer buys.")}</DialogDescription>
          </DialogHeader>
          <OptionCardGroup value={newKind} onValueChange={(value) => setNewKind(value as PlanKind)} className="gap-2">
            <OptionCard value="package" icon={<Ticket />} title={tSafe("cg3Memberships.package", "Package")} description={tSafe("cg3Memberships.packageHelp", "Visits or items, used over time")} />
            <OptionCard value="membership" icon={<BadgeCheck />} title={tSafe("cg3Memberships.membership", "Membership")} description={tSafe("cg3Memberships.membershipHelp", "Member prices for a period")} />
          </OptionCardGroup>
          <Button asChild className="w-full">
            <Link href={`/customers/memberships/plans/new?kind=${newKind}`}>{tSafe("cg3Memberships.continue", "Continue")}</Link>
          </Button>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}

type Say = (key: string, fallback: string, values?: Record<string, string | number>) => string;

/** "Package · 10 visits" / "Membership · 2 × Wash a month". */
function planSubtitle(plan: MembershipPlan, say: Say): string {
  if (plan.kind === "package") return `${say("cg3Memberships.package", "Package")} · ${say("cg3Memberships.visits", "{n, plural, one {# visit} other {# visits}}", { n: plan.totalUses })}`;
  return say("cg3Memberships.membership", "Membership");
}

/** What a plan gives: "10 × Haircut" or "15% off services · 2× points". */
function plansGive(plan: MembershipPlan, say: Say): string {
  const items = plan.items.slice(0, 2).map((item) => `${item.uses} × ${item.name}`);
  if (plan.kind === "package") return items.join(", ") + (plan.items.length > 2 ? "…" : "");
  const parts: string[] = [];
  if (plan.benefitKind === "price_list" && plan.priceListName) parts.push(plan.priceListName);
  if (plan.benefitKind === "discount") {
    const scope = plan.discountScope === "services" ? say("cg3Memberships.scope.services", "services") : plan.discountScope === "categories" ? say("cg3Memberships.scope.categories", "chosen categories") : say("cg3Memberships.scope.everything", "everything");
    parts.push(say("cg3Memberships.percentOff", "{n}% off {scope}", { n: num(plan.discountPercent), scope }));
  }
  if (num(plan.pointsMultiplier) > 1) parts.push(say("cg3Memberships.pointsTimes", "{n}× points", { n: num(plan.pointsMultiplier) }));
  return [...parts, ...items].join(" · ") || "–";
}

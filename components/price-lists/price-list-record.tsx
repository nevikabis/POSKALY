"use client";

import { useCallback, useEffect, useState } from "react";
import { History } from "@/components/icons/i/history";
import { Layers } from "@/components/icons/i/layers";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Plus } from "@/components/icons/i/plus";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { Users } from "@/components/icons/i/users";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { PageShell } from "@/components/common/page-shell";
import { RecordHeader } from "@/components/common/record-header";
import { useFieldLock } from "@/components/companies/company-scope";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { IconTile } from "@/components/common/icon-tile";
import { EmptyState } from "@/components/common/empty-state";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { Button } from "@/components/restaurant/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/restaurant/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent } from "@/components/restaurant/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { AddProductsDialog } from "./add-products-dialog";
import { AssignedTab } from "./assigned-tab";
import { headerBody } from "./header-body";
import { ItemsTab } from "./items-tab";
import { KIND_ICON } from "./kind";
import { ErrorBlock } from "./pl-blocks";
import { num, pl, type PriceListDetail } from "./pl-api";
import { usePlText } from "./pl-text";
import { ScheduleTab } from "./schedule-tab";
import { PriceListStatusMark } from "./status";
import { usePlList } from "./use-pl-list";

type TabKey = "items" | "schedule" | "assigned" | "history";

/**
 * CG3 W3-T12 (COM-PL3, COM-PL4, A2): a price list's record. Header (kind tile, name, status, meta line, Duplicate, the
 * menu, "Add products"), a stat strip, and the tabs Items, Schedule, Assigned to and History. `price_lists.view` reads;
 * `price_lists.manage` changes (the page passes `canManage`; without it the cells and fields show as text).
 */
export function PriceListRecord({ id, canManage: mayManage }: { id: string; canManage: boolean }) {
  const pt = usePlText();
  // CG3 W3-J2 (COM-CO9): head office locks the price lists for franchise staff (the record reads as text); head office sees the hint.
  const lock = useFieldLock("price.price_lists");
  const canManage = mayManage && !lock.locked;
  const router = useRouter();
  const { status, data, message, retry, setData } = usePlList<PriceListDetail>(`/api/v1/price-lists/${id}`);
  const [tab, setTab] = useState<TabKey>("items");
  const [adding, setAdding] = useState(false);
  const [rule, setRule] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [version, setVersion] = useState(0);

  // A change to the rows moves the counts (products priced, own prices), so the header is read again.
  const refresh = useCallback(async () => {
    try {
      setData(await pl<PriceListDetail>(`/api/v1/price-lists/${id}`));
    } catch {
      // The counts stay as they were; the next full load corrects them.
    }
  }, [id, setData]);
  useEffect(() => {
    if (version > 0) void refresh();
  }, [version, refresh]);

  if (status === "loading" && !data) {
    return (
      <PageShell width="record" aria-busy="true">
        <Skeleton className="h-28 w-full rounded-card" />
        <Skeleton className="h-64 w-full rounded-card" />
      </PageShell>
    );
  }
  if (status === "error" || !data) {
    return (
      <PageShell width="record">
        <ErrorBlock message={message} onRetry={retry} title={pt("record.loadFailed", "Could not load this price list")} />
      </PageShell>
    );
  }
  const list = data;
  const Icon = KIND_ICON[list.kind];
  const nobody = list.assignments.customers.length + list.assignments.groups.length + list.assignments.channels.length + list.assignments.branches.length === 0;
  const kindWords: Record<string, string> = { retail: pt("kind.retail", "Retail"), wholesale: pt("kind.wholesale", "Wholesale"), member: pt("kind.member", "Member"), branch: pt("kind.branch", "Branch"), promotion: pt("kind.promotion", "Promotion"), currency: pt("kind.currency", "Currency") };
  const reached = [
    list.assignments.groups.length ? pt("lists.groups", "{n} groups", { n: list.assignments.groups.length }) : null,
    list.assignments.customers.length ? pt("lists.customers", "{n} customers", { n: list.assignments.customers.length }) : null,
    ...list.assignments.channels.map((channel) => ({ pos: pt("channel.pos", "Till"), portal: pt("channel.portalShort", "Portal"), b2b: pt("channel.b2b", "B2B portal"), online: pt("channel.online", "Online orders") })[channel]),
  ].filter(Boolean);
  const meta = [list.currency, num(list.rulePercentOff) > 0 ? pt("lists.baseMinus", "Base −{percent}%", { percent: num(list.rulePercentOff) }) : null, reached.length ? reached.join(", ") : null].filter(Boolean).join(" · ");

  const setStatus = async () => {
    try {
      setData(await pl<PriceListDetail>(`/api/v1/price-lists/${list.id}/status`, { method: "POST", body: { status: list.status === "off" ? "active" : "off", version: list.version } }));
    } catch (error) {
      toast.error(describeApiError(error, pt("common.saveFailed", "This was not saved.")));
    }
  };
  const duplicate = async () => {
    try {
      const copy = await pl<PriceListDetail>(`/api/v1/price-lists/${list.id}/duplicate`, { method: "POST", body: {} });
      toast.success(pt("lists.duplicated", "Price list copied"));
      router.push(`/products/price-lists/${copy.id}`);
    } catch (error) {
      toast.error(describeApiError(error, pt("common.saveFailed", "This was not saved.")));
    }
  };

  return (
    <PageShell width="record" data-testid="price-list-record">
      <RecordHeader
        title={list.name}
        thumb={<IconTile icon={<Icon aria-hidden />} size="lg" className="size-14" />}
        status={<PriceListStatusMark state={list.state} look="pill" />}
        meta={
          <>
            {`${kindWords[list.kind]} · ${meta}`} {lock.mark}
          </>
        }
        actions={
          canManage ? (
            <Button variant="secondary" onClick={() => void duplicate()}>
              {pt("lists.duplicate", "Duplicate")}
            </Button>
          ) : null
        }
        more={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="secondary" size="icon" aria-label={pt("common.more", "More actions")}>
                <MoreHorizontal aria-hidden className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => window.dispatchEvent(new Event("price-list:export"))}>{pt("lists.exportCsv", "Export CSV")}</DropdownMenuItem>
              {canManage ? <DropdownMenuItem onSelect={() => void setStatus()}>{list.status === "off" ? pt("lists.turnOn", "Turn on") : pt("lists.turnOff", "Turn off")}</DropdownMenuItem> : null}
            </DropdownMenuContent>
          </DropdownMenu>
        }
        primary={
          canManage ? (
            <Button
              onClick={() => {
                setTab("items");
                setAdding(true);
              }}
            >
              <Plus aria-hidden className="size-4" />
              {pt("items.add", "Add products")}
            </Button>
          ) : null
        }
      >
        <StatStrip>
          <StatStripCell label={pt("record.productsPriced", "Products priced")} value={String(list.productsPriced)} strong />
          <StatStripCell label={pt("record.ownPrices", "Own prices")} value={String(list.ownPrices)} />
          <StatStripCell label={pt("record.customersReached", "Customers reached")} value={String(list.customersReached)} />
        </StatStrip>
      </RecordHeader>
      {lock.help}

      {nobody && list.status === "active" ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-status-warning-line bg-status-warning-soft px-4 py-3 text-body text-status-warning-ink">
          <span className="flex items-center gap-2">
            <TriangleAlert aria-hidden className="size-4" />
            {pt("record.nobody", "This list applies to no one yet")}
          </span>
          {canManage ? (
            <Button variant="secondary" size="sm" onClick={() => setTab("assigned")}>
              {pt("record.assignIt", "Assign it")}
            </Button>
          ) : null}
        </div>
      ) : null}

      <Tabs value={tab} onValueChange={(value) => setTab(value as TabKey)}>
        <UnderlineTabsList>
          <UnderlineTabsTrigger value="items" icon={Layers}>
            {pt("record.tabItems", "Items")}
          </UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="schedule" icon={CalendarClock}>
            {pt("record.tabSchedule", "Schedule")}
          </UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="assigned" icon={Users}>
            {pt("record.tabAssigned", "Assigned to")}
          </UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="history" icon={History}>
            {pt("record.tabHistory", "History")}
          </UnderlineTabsTrigger>
        </UnderlineTabsList>
        <TabsContent value="items" className="pt-4">
          <ItemsTab list={list} canManage={canManage} reloadKey={reloadKey} onChangeRule={() => setRule(true)} onAdd={() => setAdding(true)} onChanged={() => setVersion((value) => value + 1)} />
        </TabsContent>
        <TabsContent value="schedule" className="pt-4">
          <ScheduleTab list={list} canManage={canManage} timezone={null} onSaved={setData} />
        </TabsContent>
        <TabsContent value="assigned" className="pt-4">
          <AssignedTab list={list} canManage={canManage} onSaved={setData} />
        </TabsContent>
        <TabsContent value="history" className="pt-4">
          <EmptyState kind="empty" icon={<History aria-hidden />} title={pt("record.historyTitle", "Changes to this list show here")} description={pt("record.historyBody", "Created, prices changed, turned on or off, and schedule changes.")} />
        </TabsContent>
      </Tabs>

      <AddProductsDialog
        open={adding}
        onOpenChange={setAdding}
        list={list}
        onAdded={() => {
          setReloadKey((value) => value + 1);
          setVersion((value) => value + 1);
        }}
      />
      <RuleDialog open={rule} onOpenChange={setRule} list={list} onSaved={setData} />
    </PageShell>
  );
}

/** "Products not listed below": the rule (percent off the shelf price, rounding) saved with the header. */
function RuleDialog({ open, onOpenChange, list, onSaved }: { open: boolean; onOpenChange: (open: boolean) => void; list: PriceListDetail; onSaved: (list: PriceListDetail) => void }) {
  const pt = usePlText();
  const [percent, setPercent] = useState("");
  const [roundTo, setRoundTo] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setPercent(list.rulePercentOff && num(list.rulePercentOff) > 0 ? String(num(list.rulePercentOff)) : "");
    setRoundTo(list.roundTo ? String(num(list.roundTo)) : "");
    setProblem(null);
  }, [open, list.rulePercentOff, list.roundTo]);
  const value = percent === "" ? null : Number(percent);
  const invalid = value !== null && !(value >= 0 && value <= 100);
  const save = async () => {
    setSaving(true);
    try {
      const saved = await pl<PriceListDetail>(`/api/v1/price-lists/${list.id}`, { method: "PUT", body: headerBody(list, { rulePercentOff: value, roundTo: value === null || roundTo === "" ? null : Number(roundTo) }) });
      onSaved(saved);
      onOpenChange(false);
    } catch (error) {
      setProblem(describeApiError(error, pt("common.saveFailed", "This was not saved.")));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{pt("rule.title", "Rule for products without a price")}</DialogTitle>
          <DialogDescription>{pt("rule.hint", "Products not listed on this list take their base price minus this percent. Leave it empty for no rule.")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="rule-percent">{pt("new.percentOff", "Percent off the base price")}</Label>
            <Input id="rule-percent" inputMode="decimal" value={percent} aria-invalid={invalid || undefined} onChange={(event) => setPercent(event.target.value.replace(/[^0-9.]/g, ""))} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="rule-round">{pt("new.roundTo", "Round to")}</Label>
            <NativeSelect id="rule-round" value={roundTo} disabled={value === null} onChange={(event) => setRoundTo(event.target.value)}>
              <option value="">{pt("rule.noRounding", "The currency's places")}</option>
              <option value="0.01">0.01</option>
              <option value="0.05">0.05</option>
              <option value="1">1.00</option>
            </NativeSelect>
          </div>
        </div>
        {problem ? (
          <p role="alert" className="text-small text-status-danger-ink">
            {problem}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="quiet" onClick={() => onOpenChange(false)}>
            {pt("common.cancel", "Cancel")}
          </Button>
          <Button onClick={() => void save()} disabled={invalid} loading={saving}>
            {pt("common.save", "Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

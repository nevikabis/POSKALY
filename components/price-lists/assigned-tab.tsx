"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Building2 } from "@/components/icons/i/building-2";
import { Globe } from "@/components/icons/i/globe";
import { Monitor } from "@/components/icons/i/monitor";
import { Plus } from "@/components/icons/i/plus";
import { Smartphone } from "@/components/icons/i/smartphone";
import { X } from "@/components/icons/i/x";
import type { LucideIcon } from "@/components/icons/types";
import { ActionBar } from "@/components/common/action-bar";
import { IconTile } from "@/components/common/icon-tile";
import { Button } from "@/components/restaurant/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/restaurant/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { EntityPicker, type EntityPick } from "./entity-picker";
import { listBranches, listGroups, searchCustomers, searchProducts } from "./lookups";
import { money, pl, type CheckAnswer, type PriceListChannel, type PriceListDetail } from "./pl-api";
import { usePlText } from "./pl-text";
import { WinOrder } from "./price-lists-list";

const CHANNELS: Array<{ id: PriceListChannel; icon: LucideIcon }> = [
  { id: "pos", icon: Monitor },
  { id: "portal", icon: Smartphone },
  { id: "b2b", icon: Building2 },
  { id: "online", icon: Globe },
];

interface Draft {
  customers: EntityPick[];
  groups: EntityPick[];
  channels: PriceListChannel[];
  branches: EntityPick[];
}

const draftOf = (list: PriceListDetail): Draft => ({ customers: list.assignments.customers, groups: list.assignments.groups, channels: list.assignments.channels, branches: list.assignments.branches });

/**
 * CG3 W3-T12 (COM-PL4 Assigned to tab): four section cards (customers, customer groups, channels, branches; no branch
 * ticked means all of them), saved whole through the sticky save bar, then the read-only "Which price wins" card and
 * "Check a price", which asks the server what the till would charge (`priceLists.check`).
 */
export function AssignedTab({ list, canManage, onSaved }: { list: PriceListDetail; canManage: boolean; onSaved: (list: PriceListDetail) => void }) {
  const pt = usePlText();
  const [draft, setDraft] = useState<Draft>(() => draftOf(list));
  const [saving, setSaving] = useState(false);
  const [groups, setGroups] = useState<EntityPick[]>([]);
  const [branches, setBranches] = useState<EntityPick[]>([]);
  useEffect(() => setDraft(draftOf(list)), [list]);
  useEffect(() => {
    listGroups().then(setGroups).catch(() => setGroups([]));
    listBranches().then(setBranches).catch(() => setBranches([]));
  }, []);
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(list));
  const channelWords: Record<PriceListChannel, string> = { pos: pt("channel.pos", "Till"), portal: pt("channel.portal", "Customer portal"), b2b: pt("channel.b2b", "B2B portal"), online: pt("channel.online", "Online orders") };

  const searchGroups = useCallback(async (term: string) => groups.filter((group) => group.name.toLowerCase().includes(term.toLowerCase()) && !draft.groups.some((chosen) => chosen.id === group.id)), [groups, draft.groups]);
  const searchBranchList = useCallback(async (term: string) => branches.filter((branch) => branch.name.toLowerCase().includes(term.toLowerCase()) && !draft.branches.some((chosen) => chosen.id === branch.id)), [branches, draft.branches]);
  const searchNewCustomers = useCallback(async (term: string) => (await searchCustomers(term)).filter((customer) => !draft.customers.some((chosen) => chosen.id === customer.id)), [draft.customers]);

  const save = async () => {
    setSaving(true);
    try {
      const saved = await pl<PriceListDetail>(`/api/v1/price-lists/${list.id}/assignments`, {
        method: "PUT",
        body: { customerIds: draft.customers.map((row) => row.id), groupIds: draft.groups.map((row) => row.id), channels: draft.channels, branchIds: draft.branches.map((row) => row.id), version: list.version },
      });
      onSaved(saved);
      toast.success(pt("common.saved", "Saved"));
    } catch (error) {
      toast.error(describeApiError(error, pt("common.saveFailed", "This was not saved.")));
    } finally {
      setSaving(false);
    }
  };

  const chosenList = (rows: EntityPick[], onRemove: (id: string) => void, empty: string) =>
    rows.length === 0 ? (
      <p className="text-small text-ink-3">{empty}</p>
    ) : (
      <ul className="flex flex-col divide-y divide-border">
        {rows.map((row) => (
          <li key={row.id} className="flex items-center justify-between gap-3 py-2">
            <span className="flex min-w-0 items-center gap-3">
              <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-caption font-medium text-ink-2">
                {row.name.slice(0, 1).toUpperCase()}
              </span>
              <span className="truncate text-body">{row.name}</span>
            </span>
            {canManage ? (
              <Button type="button" variant="quiet" size="icon-sm" aria-label={pt("assign.remove", "Remove {name}", { name: row.name })} onClick={() => onRemove(row.id)}>
                <X aria-hidden className="size-4" />
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    );

  return (
    <div className="flex max-w-[760px] flex-col gap-4">
      <Section title={pt("assign.customers", "Customers")}>
        {chosenList(draft.customers, (id) => setDraft((d) => ({ ...d, customers: d.customers.filter((row) => row.id !== id) })), pt("assign.noCustomers", "No customers yet"))}
        {canManage ? <AddPick label={pt("assign.addCustomer", "Add a customer")} placeholder={pt("assign.searchCustomers", "Search customers")} search={searchNewCustomers} onPick={(row) => setDraft((d) => ({ ...d, customers: [...d.customers, row] }))} /> : null}
      </Section>
      <Section title={pt("assign.groups", "Customer groups")}>
        {chosenList(draft.groups, (id) => setDraft((d) => ({ ...d, groups: d.groups.filter((row) => row.id !== id) })), pt("assign.noGroups", "No groups yet"))}
        {canManage ? <AddPick label={pt("assign.addGroup", "Add a group")} placeholder={pt("assign.searchGroups", "Search groups")} search={searchGroups} onPick={(row) => setDraft((d) => ({ ...d, groups: [...d.groups, row] }))} /> : null}
      </Section>
      <Section title={pt("assign.channels", "Channels")}>
        <ul className="flex flex-col divide-y divide-border">
          {CHANNELS.map(({ id, icon: Icon }) => (
            <li key={id}>
              <label className="flex cursor-pointer items-center gap-3 py-2.5">
                <Checkbox
                  checked={draft.channels.includes(id)}
                  disabled={!canManage}
                  onCheckedChange={(checked) => setDraft((d) => ({ ...d, channels: checked ? [...d.channels, id] : d.channels.filter((channel) => channel !== id) }))}
                />
                <IconTile icon={<Icon aria-hidden />} size="sm" tone="neutral" />
                <span className="text-body">{channelWords[id]}</span>
              </label>
            </li>
          ))}
        </ul>
      </Section>
      <Section title={pt("assign.branches", "Branches")}>
        <p className="text-small text-ink-2">{draft.branches.length === 0 ? pt("assign.allBranches", "All branches") : pt("assign.onlyBranches", "Only at the branches below")}</p>
        {chosenList(draft.branches, (id) => setDraft((d) => ({ ...d, branches: d.branches.filter((row) => row.id !== id) })), pt("assign.noBranches", "None chosen: the list applies at every branch."))}
        {canManage ? <AddPick label={pt("assign.addBranch", "Add a branch")} placeholder={pt("assign.searchBranches", "Search branches")} search={searchBranchList} onPick={(row) => setDraft((d) => ({ ...d, branches: [...d.branches, row] }))} /> : null}
      </Section>

      <Section title={pt("win.title", "Which price wins")}>
        <WinOrder />
      </Section>
      <CheckPrice list={list} branches={branches} />

      {canManage ? (
        <ActionBar visible={dirty} note={pt("common.unsaved", "Unsaved changes")}>
          <Button variant="quiet" onClick={() => setDraft(draftOf(list))}>
            {pt("common.cancel", "Cancel")}
          </Button>
          <Button onClick={() => void save()} loading={saving}>
            {pt("common.save", "Save")}
          </Button>
        </ActionBar>
      ) : null}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-card border border-border bg-card p-5 shadow-card">
      <h2 className="text-title-3 font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** "Add" opens the search; picking closes it again. */
function AddPick({ label, placeholder, search, onPick }: { label: string; placeholder: string; search: (term: string) => Promise<EntityPick[]>; onPick: (pick: EntityPick) => void }) {
  const pt = usePlText();
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <div>
        <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(true)}>
          <Plus aria-hidden className="size-4" />
          {pt("assign.add", "Add")}
        </Button>
      </div>
    );
  return (
    <EntityPicker
      label={label}
      placeholder={placeholder}
      search={search}
      selected={null}
      clearLabel={pt("assign.clear", "Clear")}
      emptyText={pt("assign.noResults", "Nothing found")}
      onPick={(pick) => {
        if (pick) onPick(pick);
        setOpen(false);
      }}
    />
  );
}

/** COM-PL4 "Check a price": the sale's own pricing for one customer, product, quantity, branch, channel and day. */
function CheckPrice({ list, branches }: { list: PriceListDetail; branches: EntityPick[] }) {
  const pt = usePlText();
  const [customer, setCustomer] = useState<EntityPick | null>(null);
  const [product, setProduct] = useState<EntityPick | null>(null);
  const [qty, setQty] = useState("1");
  const [branchId, setBranchId] = useState("");
  const [channel, setChannel] = useState<PriceListChannel>("pos");
  const [day, setDay] = useState("");
  const [answer, setAnswer] = useState<CheckAnswer | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const channelWords: Record<PriceListChannel, string> = { pos: pt("channel.pos", "Till"), portal: pt("channel.portal", "Customer portal"), b2b: pt("channel.b2b", "B2B portal"), online: pt("channel.online", "Online orders") };

  const check = async () => {
    if (!product) return;
    setBusy(true);
    setProblem(null);
    try {
      setAnswer(await pl<CheckAnswer>("/api/v1/price-lists/check", { method: "POST", body: { customerId: customer?.id ?? null, productId: product.id, qty: qty || "1", locationId: branchId || null, channel, day: day || null } }));
    } catch (error) {
      setAnswer(null);
      setProblem(describeApiError(error, pt("check.failed", "The price could not be checked.")));
    } finally {
      setBusy(false);
    }
  };

  const line = useMemo(() => {
    if (!answer) return null;
    const price = money(answer.price, answer.currency);
    if (!answer.winner) return `${price} · ${pt("check.base", "Base price")}`;
    const tier = answer.winner.minQty && Number(answer.winner.minQty) > 1 ? `, ${answer.winner.minQty}+ ${pt("check.tier", "tier")}` : "";
    const beaten = answer.beaten[0] ? ` · ${pt("check.beats", "beats {list} ({price})", { list: answer.beaten[0].name, price: money(answer.beaten[0].price, answer.currency) })}` : "";
    return `${price} · ${answer.winner.name}${tier}${beaten}`;
  }, [answer, pt]);

  return (
    <section className="flex flex-col gap-4 rounded-card border border-border bg-card p-5 shadow-card">
      <h2 className="text-title-3 font-semibold">{pt("check.title", "Check a price")}</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <EntityPicker label={pt("check.customer", "Customer")} placeholder={pt("check.anyCustomer", "Any customer")} search={searchCustomers} selected={customer} onPick={setCustomer} clearLabel={pt("assign.clear", "Clear")} emptyText={pt("assign.noResults", "Nothing found")} />
        <EntityPicker label={pt("check.product", "Product")} placeholder={pt("items.search", "Search products")} search={searchProducts} selected={product} onPick={setProduct} clearLabel={pt("assign.clear", "Clear")} emptyText={pt("assign.noResults", "Nothing found")} />
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="check-qty">{pt("check.qty", "Quantity")}</Label>
          <Input id="check-qty" inputMode="decimal" value={qty} onChange={(event) => setQty(event.target.value.replace(/[^0-9.]/g, ""))} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="check-branch">{pt("check.branch", "Branch")}</Label>
          <NativeSelect id="check-branch" value={branchId} onChange={(event) => setBranchId(event.target.value)}>
            <option value="">{pt("check.firstBranch", "Default branch")}</option>
            {branches.map((branch) => (
              <option key={branch.id} value={branch.id}>
                {branch.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="check-channel">{pt("check.channel", "Channel")}</Label>
          <NativeSelect id="check-channel" value={channel} onChange={(event) => setChannel(event.target.value as PriceListChannel)}>
            {CHANNELS.map(({ id }) => (
              <option key={id} value={id}>
                {channelWords[id]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="check-day">{pt("check.date", "Date")}</Label>
          <DateField id="check-day" value={day} placeholder={pt("check.today", "Today")} onChange={setDay} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" disabled={!product} loading={busy} onClick={() => void check()}>
          {pt("check.run", "Check")}
        </Button>
        {line ? (
          <p role="status" className="text-body font-medium tabular-nums">
            {line}
          </p>
        ) : null}
        {problem ? (
          <p role="alert" className="text-small text-status-danger-ink">
            {problem}
          </p>
        ) : null}
      </div>
      <p className="text-caption text-ink-3">{pt("check.note", "Checked with the till's own pricing for {list} and every other list that applies.", { list: list.name })}</p>
    </section>
  );
}

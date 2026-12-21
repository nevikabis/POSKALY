"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { PageHeader } from "@/components/common/page-header";
import { PurchaseItemPicker } from "@/components/purchasing/purchase-item-picker";
import { SupplierPicker, type PickedSupplier } from "@/components/purchasing/supplier-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { dec, newKey, qty, wsGet, wsPost, type Requisition, type RequisitionRow } from "@/components/wholesale/schemes/scheme-api";

/**
 * BT W3 Wholesale (D-765; 00-shared "requisition"): Inventory → Requisitions.
 *
 * - Raise: a branch, the lines (item, how many), needed by, why. It waits for someone else's approval.
 * - Open one: approve or reject it (not one's own), cancel it, and order part of it from a supplier (the quantities and
 *   unit costs to order now); again for the rest or another supplier. The orders made are listed with their lines.
 */

interface Ref {
  id: string;
  name: string;
}
interface DraftLine {
  productId: string;
  variantId: string | null;
  name: string;
  unitSymbol: string;
  qty: string;
  /** BT Wholesale QA (posmic D-804): the item's packs and the one the quantity is typed in ("" the stock unit); sent in the stock unit. */
  packs?: Array<{ id: string; name: string; symbol: string; factor: number }>;
  packId?: string;
}

/** BT Wholesale QA (posmic D-804): a typed quantity in the stock unit (a pack's × its factor, six places). */
const baseQtyOf = (line: DraftLine): string => {
  const pack = line.packId ? line.packs?.find((each) => each.id === line.packId) : undefined;
  if (!pack) return line.qty;
  const value = Number(line.qty);
  return Number.isFinite(value) ? String(Math.round(value * pack.factor * 1e6) / 1e6) : line.qty;
};

export function RequisitionsPage({ canOrder }: { canOrder: boolean }) {
  const t = useFallbackTranslator(useTranslations());
  const [rows, setRows] = useState<RequisitionRow[] | null>(null);
  const [status, setStatus] = useState("open");
  const [open, setOpen] = useState<Requisition | null>(null);
  const [branches, setBranches] = useState<Ref[]>([]);

  useEffect(() => {
    apiClient
      .get<{ locations: Array<{ id: string; name: string }> }>("/api/locations")
      .then((answer) => setBranches((answer.locations ?? []).map((row) => ({ id: row.id, name: row.name }))))
      .catch(() => setBranches([]));
  }, []);

  const load = useCallback(async () => {
    try {
      setRows((await wsGet<{ requisitions: RequisitionRow[] }>("/requisitions", { status })).requisitions);
    } catch (error) {
      setRows([]);
      toast.error(describeApiError(error, t("requisitions.loadFailed", "The requisitions could not be loaded")));
    }
  }, [status, t]);
  useEffect(() => {
    void load();
  }, [load]);

  const openOne = async (id: string) => {
    try {
      setOpen(await wsGet<Requisition>(`/requisitions/${id}`));
    } catch (error) {
      toast.error(describeApiError(error, t("requisitions.loadFailed", "The requisitions could not be loaded")));
    }
  };

  return (
    <div className="mx-auto w-full max-w-[1100px] space-y-6 px-4 py-6 sm:px-6" data-testid="requisitions-page">
      <PageHeader title={t("requisitions.pageTitle", "Requisitions")} description={t("requisitions.pageDescription", "A branch asks for goods; an approver approves; purchasing orders them.")} />
      <RaiseForm
        branches={branches}
        onRaised={async (made) => {
          setOpen(made);
          await load();
        }}
      />
      <div className="flex items-center gap-2">
        <NativeSelect aria-label={t("wholesale.common.status", "Status")} value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="open">{t("requisitions.filterOpen", "Open")}</option>
          <option value="all">{t("requisitions.filterAll", "All")}</option>
          {(["pending", "approved", "partly_ordered", "ordered", "rejected", "cancelled"] as const).map((key) => (
            <option key={key} value={key}>
              {t(`requisitions.status.${key}`, key.replace("_", " "))}
            </option>
          ))}
        </NativeSelect>
      </div>
      {rows === null ? (
        <Skeleton className="h-40 w-full" />
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("requisitions.none", "No requisition here.")}</p>
      ) : (
        <table className="w-full text-sm" data-testid="requisitions-table">
          <thead className="text-start text-muted-foreground">
            <tr>
              <th className="py-1">{t("requisitions.number", "Requisition")}</th>
              <th className="py-1">{t("wholesale.common.branch", "Branch")}</th>
              <th className="py-1">{t("requisitions.requestedBy", "Asked by")}</th>
              <th className="py-1">{t("requisitions.neededBy", "Needed by")}</th>
              <th className="py-1 text-end">{t("requisitions.lines", "Lines")}</th>
              <th className="py-1 text-end">{t("requisitions.leftLines", "Lines left to order")}</th>
              <th className="py-1">{t("wholesale.common.status", "Status")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((row) => (
              <tr key={row.id} className="cursor-pointer hover:bg-muted/40" onClick={() => void openOne(row.id)} data-requisition-row={row.id}>
                <td className="py-1 font-medium">{row.number}</td>
                <td className="py-1">{row.location.name}</td>
                <td className="py-1">{row.requestedBy.name ?? ""}</td>
                <td className="py-1">{row.neededBy ?? ""}</td>
                <td className="py-1 text-end">{row.lines}</td>
                <td className="py-1 text-end">{row.remainingLines}</td>
                <td className="py-1">{t(`requisitions.status.${row.status}`, row.status.replace("_", " "))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open ? (
        <RequisitionPanel
          requisition={open}
          canOrder={canOrder}
          onChange={async (next) => {
            setOpen(next);
            await load();
          }}
        />
      ) : null}
    </div>
  );
}

function RaiseForm({ branches, onRaised }: { branches: Ref[]; onRaised: (made: Requisition) => Promise<void> }) {
  const t = useFallbackTranslator(useTranslations());
  const [locationId, setLocationId] = useState("");
  const [neededBy, setNeededBy] = useState("");
  const [reason, setReason] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [saving, setSaving] = useState(false);
  const raise = async () => {
    setSaving(true);
    try {
      const made = await wsPost<Requisition>("/requisitions", {
        locationId,
        neededBy: neededBy || null,
        reason: reason || null,
        lines: lines.map((line) => ({ productId: line.productId, variantId: line.variantId, qty: baseQtyOf(line) })),
        requestKey: newKey(),
      });
      toast.success(t("requisitions.raised", "{number} waits for approval", { number: made.number }));
      setLines([]);
      setReason("");
      await onRaised(made);
    } catch (error) {
      toast.error(describeApiError(error, t("requisitions.saveFailed", "The requisition was not saved")));
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="space-y-3 rounded-md border border-line p-4" data-testid="requisition-form">
      <h2 className="text-body font-semibold">{t("requisitions.newTitle", "Ask for goods")}</h2>
      <div className="flex flex-wrap items-end gap-3">
        <NativeSelect aria-label={t("wholesale.common.branch", "Branch")} value={locationId} onChange={(event) => setLocationId(event.target.value)}>
          <option value="">{t("wholesale.common.chooseBranch", "Choose a branch")}</option>
          {branches.map((branch) => (
            <option key={branch.id} value={branch.id}>
              {branch.name}
            </option>
          ))}
        </NativeSelect>
        <Input aria-label={t("requisitions.neededBy", "Needed by")} type="date" className="w-[170px]" value={neededBy} onChange={(event) => setNeededBy(event.target.value)} />
        <Input aria-label={t("requisitions.reason", "Why")} placeholder={t("requisitions.reasonPlaceholder", "Eid stock for the depot")} className="min-w-[240px] flex-1" value={reason} onChange={(event) => setReason(event.target.value)} />
      </div>
      {locationId ? (
        <PurchaseItemPicker
          locationId={locationId}
          taken={new Set(lines.map((line) => `${line.productId}|${line.variantId ?? ""}`))}
          placeholder={t("requisitions.addItem", "Add an item")}
          onPick={(item) => {
            const packs = (item.packs ?? []).map((pack) => ({ id: pack.id, name: pack.name, symbol: pack.symbol, factor: pack.factor }));
            const start = item.packs?.find((pack) => pack.defaultBuy)?.id ?? "";
            setLines((list) => [...list, { productId: item.productId, variantId: item.variantId, name: item.name, unitSymbol: item.unit.symbol, qty: "1", packs, packId: start }]);
          }}
        />
      ) : null}
      {lines.length ? (
        <ul className="divide-y divide-line rounded-md border border-line text-sm">
          {lines.map((line, index) => (
            <li key={`${line.productId}|${line.variantId ?? ""}`} className="flex items-center justify-between gap-2 px-3 py-1">
              <span>{line.name}</span>
              <span className="flex items-center gap-2">
                <Input
                  aria-label={t("requisitions.qty", "How many")}
                  inputMode="decimal"
                  className="w-24"
                  value={line.qty}
                  onChange={(event) => setLines((list) => list.map((each, at) => (at === index ? { ...each, qty: event.target.value } : each)))}
                />
                {line.packs && line.packs.length > 0 ? (
                  <NativeSelect
                    aria-label={t("requisitions.unit", "Unit")}
                    value={line.packId ?? ""}
                    onChange={(event) => setLines((list) => list.map((each, at) => (at === index ? { ...each, packId: event.target.value } : each)))}
                  >
                    <option value="">{line.unitSymbol}</option>
                    {line.packs.map((pack) => (
                      <option key={pack.id} value={pack.id}>{`${pack.name} (${pack.factor} ${line.unitSymbol})`}</option>
                    ))}
                  </NativeSelect>
                ) : (
                  <span className="text-xs text-muted-foreground">{line.unitSymbol}</span>
                )}
                <Button type="button" variant="ghost" size="icon-sm" aria-label={t("wholesale.common.remove", "Remove")} onClick={() => setLines((list) => list.filter((_, at) => at !== index))}>
                  ×
                </Button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <Button disabled={saving || !locationId || lines.length === 0 || lines.some((line) => !(dec(line.qty) > 0))} onClick={() => void raise()}>
        {t("requisitions.raise", "Send for approval")}
      </Button>
    </section>
  );
}

function RequisitionPanel({ requisition, canOrder, onChange }: { requisition: Requisition; canOrder: boolean; onChange: (next: Requisition) => Promise<void> }) {
  const t = useFallbackTranslator(useTranslations());
  const [supplier, setSupplier] = useState<PickedSupplier | null>(null);
  const [take, setTake] = useState<Record<string, { qty: string; unitCost: string }>>({});
  const [send, setSend] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    setTake(Object.fromEntries(requisition.lines.map((line) => [line.id, { qty: line.remainingQty, unitCost: "" }])));
  }, [requisition]);

  const decide = async (decision: "approve" | "reject") => {
    try {
      await onChange(await wsPost<Requisition>(`/requisitions/${requisition.id}/decision`, { decision, note: note || null }));
    } catch (error) {
      toast.error(describeApiError(error, t("requisitions.saveFailed", "The requisition was not saved")));
    }
  };
  const cancel = async () => {
    try {
      await onChange(await wsPost<Requisition>(`/requisitions/${requisition.id}/cancel`, { note: note || null }));
    } catch (error) {
      toast.error(describeApiError(error, t("requisitions.saveFailed", "The requisition was not saved")));
    }
  };
  const order = async () => {
    if (!supplier) return;
    const lines = requisition.lines
      .filter((line) => dec(take[line.id]?.qty) > 0)
      .map((line) => ({ lineId: line.id, qty: take[line.id]!.qty, unitCost: take[line.id]!.unitCost || "0" }));
    try {
      const answer = await wsPost<{ requisition: Requisition; purchaseOrder: { id: string; number: string } }>(`/requisitions/${requisition.id}/orders`, { supplierId: supplier.id, lines, send, conversionKey: newKey() });
      toast.success(t("requisitions.made", "Purchase order {number} made", { number: answer.purchaseOrder.number }));
      await onChange(answer.requisition);
    } catch (error) {
      toast.error(describeApiError(error, t("requisitions.orderFailed", "The order was not made")));
    }
  };

  const orderable = requisition.can.order && canOrder;
  return (
    <section className="space-y-3 rounded-md border border-line p-4" data-testid="requisition-panel">
      <h2 className="text-body font-semibold">
        {requisition.number} · {requisition.location.name} · {t(`requisitions.status.${requisition.status}`, requisition.status.replace("_", " "))}
      </h2>
      {requisition.reason ? <p className="text-sm text-muted-foreground">{requisition.reason}</p> : null}
      <table className="w-full text-sm">
        <thead className="text-start text-muted-foreground">
          <tr>
            <th className="py-1">{t("requisitions.item", "Item")}</th>
            <th className="py-1 text-end">{t("requisitions.asked", "Asked")}</th>
            <th className="py-1 text-end">{t("requisitions.ordered", "Ordered")}</th>
            {orderable ? <th className="py-1 text-end">{t("requisitions.orderNow", "Order now")}</th> : null}
            {orderable ? <th className="py-1 text-end">{t("requisitions.unitCost", "Unit cost")}</th> : null}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {requisition.lines.map((line) => (
            <tr key={line.id}>
              <td className="py-1">{line.name}</td>
              <td className="py-1 text-end">{qty(line.qty)}</td>
              <td className="py-1 text-end">{qty(line.orderedQty)}</td>
              {orderable ? (
                <td className="py-1 text-end">
                  <Input aria-label={t("requisitions.orderNow", "Order now")} inputMode="decimal" className="ms-auto w-24" value={take[line.id]?.qty ?? ""} onChange={(event) => setTake((all) => ({ ...all, [line.id]: { qty: event.target.value, unitCost: all[line.id]?.unitCost ?? "" } }))} />
                </td>
              ) : null}
              {orderable ? (
                <td className="py-1 text-end">
                  <Input aria-label={t("requisitions.unitCost", "Unit cost")} inputMode="decimal" className="ms-auto w-24" value={take[line.id]?.unitCost ?? ""} onChange={(event) => setTake((all) => ({ ...all, [line.id]: { qty: all[line.id]?.qty ?? "", unitCost: event.target.value } }))} />
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
      {requisition.orders.length ? (
        <ul className="text-sm text-muted-foreground" data-testid="requisition-orders">
          {requisition.orders.map((order) => (
            <li key={order.purchaseOrderId}>
              {order.number} · {order.status} · {order.lines.length} {t("requisitions.lines", "Lines")}
            </li>
          ))}
        </ul>
      ) : null}
      <Input aria-label={t("requisitions.note", "Note")} placeholder={t("requisitions.note", "Note")} value={note} onChange={(event) => setNote(event.target.value)} />
      <div className="flex flex-wrap items-end gap-2">
        {requisition.can.approve ? (
          <>
            <Button onClick={() => void decide("approve")}>{t("requisitions.approve", "Approve")}</Button>
            <Button variant="secondary" onClick={() => void decide("reject")}>
              {t("requisitions.reject", "Reject")}
            </Button>
          </>
        ) : null}
        {requisition.can.cancel ? (
          <Button variant="secondary" onClick={() => void cancel()}>
            {t("requisitions.cancel", "Cancel")}
          </Button>
        ) : null}
      </div>
      {orderable ? (
        <div className="flex flex-wrap items-end gap-3 border-t border-line pt-3">
          <div className="min-w-[240px]">
            <SupplierPicker value={supplier} onChange={setSupplier} id="requisition-supplier" />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={send} onChange={(event) => setSend(event.target.checked)} />
            {t("requisitions.send", "Send the order now")}
          </label>
          <Button disabled={!supplier} onClick={() => void order()}>
            {t("requisitions.makeOrder", "Make the purchase order")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

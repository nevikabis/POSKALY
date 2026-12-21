"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { PagePrimary } from "@/components/common/section-page";
import { Layers } from "@/components/icons/i/layers";
import { ProductPicker, useBranches, type PickedProduct } from "@/components/jobs/job-pickers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { lGet, lPost, newKey, type Batch, type BatchListItem, type Machine, type QueueView } from "@/lib/laundry/laundry-api";
import { LAUNDRY_BATCH_DEPARTMENTS, machineTypesFor } from "@/lib/laundry/laundry-sections";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { GarmentScan } from "./garment-scan";
import type { LaundryCan } from "./laundry-page";

/**
 * BT L Laundry (D-780): wash batches. Make one from the garments waiting in wash, dry clean or dry at a branch (the machine
 * and program as written on it); start it with the chemicals used (they leave stock now, and their cost is the batch's);
 * finish it (the garments move on) or record it failed (they wash again) and re-run it. The list shows each batch's cost and
 * cost per garment.
 *
 * BT L2 (D-783): a batch names a machine of the register (the branch's machines of the department's kind; a machine that is
 * down shows why and cannot be chosen) and the load in kg (left empty: the garments' weights); the server refuses a load over
 * the machine's capacity or a machine down. A scan adds a waiting garment to the batch being made.
 */
export function BatchesSection({ can }: { can: LaundryCan }) {
  const t = useTranslations("laundry.batches");
  const tDept = useTranslations("laundry.departments");
  const branches = useBranches();
  const formatMoney = useCurrencyFormatter();
  const money = (amount: string | null | undefined) => (amount === null || amount === undefined || amount === "" ? "—" : formatMoney(Number(amount)));
  const [batches, setBatches] = useState<BatchListItem[] | null>(null);
  const [detail, setDetail] = useState<Batch | null>(null);
  const [making, setMaking] = useState<{ locationId: string; department: string; machine: string; machineId: string; loadKg: string; program: string; waiting: QueueView | null; chosen: string[]; acceptBleed: boolean } | null>(null);
  const [machines, setMachines] = useState<Machine[]>([]);
  const [chemicals, setChemicals] = useState<Array<{ product: PickedProduct; qty: string }>>([]);
  const [failReason, setFailReason] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setBatches((await lGet<{ batches: BatchListItem[] }>("/batches", { limit: 100 })).batches);
    } catch (error) {
      setBatches([]);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [t]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    lGet<{ machines: Machine[] }>("/machines")
      .then((answer) => setMachines(answer.machines))
      .catch(() => setMachines([]));
  }, []);

  const open = async (id: string) => {
    try {
      setDetail(await lGet<Batch>(`/batches/${id}`));
      setChemicals([]);
      setFailReason("");
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  };

  const run = async (work: () => Promise<Batch | { batch: Batch } | unknown>) => {
    setBusy(true);
    try {
      const answer = (await work()) as Batch | { batch: Batch } | undefined;
      const batch = answer && typeof answer === "object" && "batch" in answer ? answer.batch : (answer as Batch | undefined);
      if (batch && typeof batch === "object" && "id" in batch) await open(batch.id);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  const loadWaiting = async (locationId: string, department: string) => {
    if (!making) return;
    try {
      const waiting = await lGet<QueueView>(`/queues/${department}`, { locationId: locationId || undefined });
      const keepMachine = machines.some((machine) => machine.id === making.machineId && machine.locationId === locationId && machineTypesFor(department).includes(machine.machineType));
      setMaking({ ...making, locationId, department, waiting, chosen: [], machineId: keepMachine ? making.machineId : "" });
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  };

  const columns: RecordColumn[] = [
    { key: "batch", head: t("heads.batch"), icon: Layers, width: "minmax(0,1fr)" },
    { key: "garments", head: t("heads.garments"), width: "8rem", end: true },
    { key: "cost", head: t("heads.cost"), width: "12rem", end: true },
    { key: "status", head: t("heads.status"), width: "8rem" },
  ];
  const statusBadge = (status: BatchListItem["status"]) => <Badge variant={status === "done" ? "success" : status === "failed" ? "danger" : status === "running" ? "info" : "neutral"} dot>{t(`status.${status}`)}</Badge>;

  return (
    <section className="space-y-4" data-testid="laundry-batches">
      <PagePrimary>
        {can.update ? <Button onClick={() => setMaking({ locationId: branches[0]?.id ?? "", department: "wash", machine: "", machineId: "", loadKg: "", program: "", waiting: null, chosen: [], acceptBleed: false })}>{t("make")}</Button> : null}
      </PagePrimary>
      {batches && batches.length === 0 ? (
        <EmptyState kind="empty" icon={<Layers />} title={t("empty")} description={t("emptyText")} />
      ) : (
        <RecordList columns={columns} aria-busy={!batches}>
          {batches ? (
            <RecordRows>
              {batches.map((batch) => (
                <li key={batch.id}>
                  <button type="button" className={RECORD_ROW} onClick={() => void open(batch.id)}>
                    <RecordLead>
                      <span className="block truncate text-body font-semibold text-ink">{batch.number}</span>
                      <span className="block truncate text-caption font-normal text-ink-3">{tDept(batch.department)} · {batch.machine ?? "—"}</span>
                      <RecordFold className="truncate text-caption">{t("garments", { count: batch.garmentCount })} · {t("cost", { cost: money(batch.chemicalCost), each: money(batch.costPerGarment) })}</RecordFold>
                    </RecordLead>
                    <RecordCell end>{t("garments", { count: batch.garmentCount })}</RecordCell>
                    <RecordCell end className="text-ink-2">{t("cost", { cost: money(batch.chemicalCost), each: money(batch.costPerGarment) })}</RecordCell>
                    <RecordCell>{statusBadge(batch.status)}</RecordCell>
                    <RecordEnd className="@3xl/records:hidden">{statusBadge(batch.status)}</RecordEnd>
                  </button>
                </li>
              ))}
            </RecordRows>
          ) : <RecordLoading rows={5} />}
        </RecordList>
      )}

      {making ? (
        <FormDialog
          size="lg"
          title={t("make")}
          onClose={() => setMaking(null)}
          testId="laundry-batch-form"
          foot={
            <>
              <Button variant="secondary" onClick={() => setMaking(null)}>{t("cancel")}</Button>
              <Button
                disabled={busy || making.chosen.length === 0 || !making.locationId}
                onClick={() =>
                  void run(async () => {
                    const made = await lPost<{ batch: Batch }>(
                      "/batches",
                      {
                        locationId: making.locationId,
                        department: making.department,
                        machine: making.machineId ? null : making.machine.trim() || null,
                        machineId: making.machineId || null,
                        loadKg: making.loadKg.trim() ? making.loadKg.trim() : null,
                        program: making.program.trim() || null,
                        garmentIds: making.chosen,
                        acceptBleedRisk: making.acceptBleed,
                      },
                      newKey(),
                    );
                    setMaking(null);
                    return made;
                  })
                }
              >
                {t("save")}
              </Button>
            </>
          }
        >
          <FormSection>
            <GarmentScan
              locationId={making.locationId || null}
              onGarment={(garment) => {
                const waiting = making.waiting?.items.some((item) => item.garment.id === garment.id);
                if (!waiting) {
                  toast.error(t("notWaiting", { number: garment.number }));
                  return;
                }
                setMaking({ ...making, chosen: making.chosen.includes(garment.id) ? making.chosen : [...making.chosen, garment.id] });
              }}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="batch-branch" label={t("branch")}>
                <NativeSelect id="batch-branch" value={making.locationId} onChange={(event) => void loadWaiting(event.target.value, making.department)}>
                  {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                </NativeSelect>
              </FormField>
              <FormField id="batch-department" label={t("department")}>
                <NativeSelect id="batch-department" value={making.department} onChange={(event) => void loadWaiting(making.locationId, event.target.value)}>
                  {LAUNDRY_BATCH_DEPARTMENTS.map((key) => <option key={key} value={key}>{tDept(key)}</option>)}
                </NativeSelect>
              </FormField>
              <FormField id="batch-machine" label={t("machine")}>
                <NativeSelect id="batch-machine" value={making.machineId} onChange={(event) => setMaking({ ...making, machineId: event.target.value })}>
                  <option value="">{t("noMachine")}</option>
                  {machines
                    .filter((machine) => machine.locationId === making.locationId && machineTypesFor(making.department).includes(machine.machineType))
                    .map((machine) => (
                      <option key={machine.id} value={machine.id} disabled={!machine.available}>
                        {machine.name}
                        {machine.capacityKg ? ` · ${t("capacity", { kg: Number(machine.capacityKg) })}` : ""}
                        {!machine.available ? ` · ${t("down")}${machine.downReason ? `: ${machine.downReason}` : ""}` : machine.runningBatch ? ` · ${t("busy", { number: machine.runningBatch })}` : ""}
                      </option>
                    ))}
                </NativeSelect>
              </FormField>
              {!making.machineId ? (
                <FormField id="batch-machine-text" label={t("machineText")}>
                  <Input id="batch-machine-text" value={making.machine} onChange={(event) => setMaking({ ...making, machine: event.target.value })} />
                </FormField>
              ) : null}
              <FormField id="batch-load" label={t("loadKg")}>
                <Input id="batch-load" inputMode="decimal" value={making.loadKg} onChange={(event) => setMaking({ ...making, loadKg: event.target.value })} />
              </FormField>
              <FormField id="batch-program" label={t("program")}>
                <Input id="batch-program" value={making.program} onChange={(event) => setMaking({ ...making, program: event.target.value })} />
              </FormField>
            </div>
          </FormSection>
          <FormSection action={<Button size="sm" variant="secondary" onClick={() => void loadWaiting(making.locationId, making.department)}>{t("showWaiting")}</Button>}>
            {making.waiting ? (
              <ul className="max-h-64 space-y-2 overflow-auto text-small">
                {making.waiting.items.map(({ garment }) => (
                  <li key={garment.id}>
                    <label className="flex items-center gap-2">
                      <Checkbox checked={making.chosen.includes(garment.id)} onCheckedChange={(checked) => setMaking({ ...making, chosen: checked ? [...making.chosen, garment.id] : making.chosen.filter((id) => id !== garment.id) })} />
                      {garment.number} {garment.kind} {garment.colour ?? ""} {garment.bleedRisk ? <Badge variant="warning">{t("bleed")}</Badge> : null}
                    </label>
                  </li>
                ))}
              </ul>
            ) : null}
            <label className="flex items-center gap-2 text-small">
              <Checkbox checked={making.acceptBleed} onCheckedChange={(checked) => setMaking({ ...making, acceptBleed: checked })} />
              {t("acceptBleed")}
            </label>
          </FormSection>
        </FormDialog>
      ) : null}

      {detail ? (
        <FormDialog
          size="lg"
          title={`${detail.number} · ${tDept(detail.department)}`}
          badge={statusBadge(detail.status)}
          description={[detail.machine, detail.loadKg ? t("load", { kg: Number(detail.loadKg) }) : null, detail.program, detail.failReason].filter(Boolean).join(" · ") || undefined}
          onClose={() => setDetail(null)}
          testId="laundry-batch-detail"
        >
          {detail.machineId && machines.some((machine) => machine.id === detail.machineId && !machine.available) ? (
            <p className="mt-4 rounded-control border border-status-danger-line bg-status-danger-soft p-2 text-small" data-testid="laundry-machine-down">
              {t("machineDown", { name: detail.machine ?? "" })} {machines.find((machine) => machine.id === detail.machineId)?.downReason ?? ""}
            </p>
          ) : null}
          <FormSection>
            <ul className="text-small">{detail.garments.map((garment) => <li key={garment.id}>{garment.number} {garment.kind} {garment.colour ?? ""} · {garment.customerName}</li>)}</ul>
          </FormSection>
          {detail.chemicals.length > 0 ? (
            <FormSection>
              <ul className="space-y-1 text-small">
                {detail.chemicals.map((chemical) => <li key={chemical.id}>{chemical.name} × {chemical.qty} = {money(chemical.lineCost)}</li>)}
                <li className="font-semibold">{t("cost", { cost: money(detail.chemicalCost), each: money(detail.costPerGarment) })}</li>
                {detail.costPerKg ? <li className="text-ink-3">{t("costPerKg", { cost: money(detail.costPerKg) })}</li> : null}
              </ul>
            </FormSection>
          ) : null}
          {can.update && detail.status === "open" ? (
            <FormSection>
              <ProductPicker placeholder={t("chemical")} onPick={(product) => setChemicals([...chemicals.filter((entry) => entry.product.id !== product.id), { product, qty: "1" }])} />
              {chemicals.map((entry, index) => (
                <div key={entry.product.id} className="flex items-center gap-2 text-small">
                  <span className="flex-1">{entry.product.name}</span>
                  <Input className="w-28" aria-label={t("qty")} inputMode="decimal" value={entry.qty} onChange={(event) => setChemicals(chemicals.map((row, at) => (at === index ? { ...row, qty: event.target.value } : row)))} />
                  <Button size="sm" variant="ghost" onClick={() => setChemicals(chemicals.filter((_, at) => at !== index))}>{t("remove")}</Button>
                </div>
              ))}
              <div className="flex gap-2">
                <Button disabled={busy} onClick={() => void run(() => lPost(`/batches/${detail.id}/start`, { chemicals: chemicals.filter((entry) => Number(entry.qty) > 0).map((entry) => ({ productId: entry.product.id, qty: entry.qty })) }))}>{t("start")}</Button>
                <Button variant="ghost" disabled={busy} onClick={() => void run(() => lPost(`/batches/${detail.id}/cancel`))}>{t("cancelBatch")}</Button>
              </div>
            </FormSection>
          ) : null}
          {can.update && detail.status === "running" ? (
            <FormSection>
              <div className="flex flex-wrap items-center gap-2">
                <Button disabled={busy} onClick={() => void run(() => lPost(`/batches/${detail.id}/finish`))}>{t("finish")}</Button>
                <Input className="max-w-xs" aria-label={t("failReason")} placeholder={t("failReason")} value={failReason} onChange={(event) => setFailReason(event.target.value)} />
                <Button variant="secondary" disabled={busy || !failReason.trim()} onClick={() => void run(() => lPost(`/batches/${detail.id}/fail`, { reason: failReason.trim() }))}>{t("fail")}</Button>
              </div>
            </FormSection>
          ) : null}
          {can.update && detail.status === "failed" && !detail.recoveryBatchId ? (
            <FormSection>
              <Button disabled={busy} onClick={() => void run(() => lPost(`/batches/${detail.id}/recover`, {}, newKey()))}>{t("recover")}</Button>
            </FormSection>
          ) : null}
        </FormDialog>
      ) : null}
    </section>
  );
}

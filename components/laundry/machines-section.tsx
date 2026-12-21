"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useBranches } from "@/components/jobs/job-pickers";
import { EmptyState } from "@/components/common/empty-state";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { IconTile } from "@/components/common/icon-tile";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { PagePrimary } from "@/components/common/section-page";
import { Activity } from "@/components/icons/i/activity";
import { Scale } from "@/components/icons/i/scale";
import { WashingMachine } from "@/components/icons/i/washing-machine";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { lGet, lPost, lPut, newKey, type Machine, type MachineAsset, type MachineType } from "@/lib/laundry/laundry-api";
import { LAUNDRY_MACHINE_TYPES } from "@/lib/laundry/laundry-sections";
import type { LaundryCan } from "./laundry-page";

/**
 * BT L2 Laundry (D-783, 11-laundry.md "Machine register"): the machines of a laundry, each a fixed asset of accounting
 * (Accounting › Fixed assets holds its number, cost and depreciation) with its type, capacity in kg and branch. Each shows
 * whether it is up now (Lane S's maintenance: a breakdown's ticket takes it down until the ticket closes in Inventory ›
 * Maintenance) and the batch running in it. Anyone who updates jobs reports a breakdown; the register is the manager's.
 */

interface Draft {
  id: string | null;
  assetId: string;
  name: string;
  machineType: MachineType;
  capacityKg: string;
  locationId: string;
  note: string;
}

export function MachinesSection({ can }: { can: LaundryCan }) {
  const t = useTranslations("laundry.machines");
  const branches = useBranches();
  const [machines, setMachines] = useState<Machine[] | null>(null);
  const [assets, setAssets] = useState<MachineAsset[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [breaking, setBreaking] = useState<{ id: string; problem: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setMachines((await lGet<{ machines: Machine[] }>("/machines", { includeArchived: "1" })).machines);
    } catch (error) {
      setMachines([]);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [t]);
  useEffect(() => void load(), [load]);

  const startDraft = async (machine: Machine | null) => {
    if (can.manage && !machine) {
      try {
        setAssets((await lGet<{ assets: MachineAsset[] }>("/machines/assets")).assets);
      } catch (error) {
        toast.error(describeApiError(error, t("loadFailed")));
      }
    }
    setDraft(
      machine
        ? { id: machine.id, assetId: machine.assetId, name: machine.name, machineType: machine.machineType, capacityKg: machine.capacityKg ?? "", locationId: machine.locationId, note: machine.note ?? "" }
        : { id: null, assetId: "", name: "", machineType: "wash", capacityKg: "", locationId: branches[0]?.id ?? "", note: "" },
    );
  };

  const run = async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await work();
      await load();
      if (done) toast.success(done);
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      const body = { assetId: draft!.assetId, name: draft!.name.trim() || null, machineType: draft!.machineType, capacityKg: draft!.capacityKg.trim() ? draft!.capacityKg.trim() : null, locationId: draft!.locationId || null, note: draft!.note.trim() || null };
      if (draft!.id) await lPut(`/machines/${draft!.id}`, body);
      else await lPost("/machines", body);
      setDraft(null);
    }, t("saved"));

  const chosenAsset = assets.find((asset) => asset.id === draft?.assetId);

  const columns: RecordColumn[] = [
    { key: "machine", head: t("heads.machine"), icon: WashingMachine, width: "minmax(0,1fr)" },
    { key: "holds", head: t("heads.holds"), icon: Scale, width: "6rem", end: true },
    { key: "state", head: t("heads.state"), icon: Activity, width: "14rem" },
    { key: "act", head: <span className="sr-only">{t("heads.act")}</span>, width: "auto" },
  ];

  return (
    <section className="space-y-4" data-testid="laundry-machines">
      <PagePrimary>{can.manage ? <Button onClick={() => void startDraft(null)}>{t("add")}</Button> : null}</PagePrimary>
      {machines && machines.length === 0 ? (
        <EmptyState kind="empty" icon={<WashingMachine />} title={t("empty")} description={t("emptyText")} />
      ) : (
        <RecordList columns={columns} aria-busy={!machines}>
          {machines ? (
            <RecordRows>
              {machines.map((machine) => {
                const broken = machine.status === "active" && !machine.available;
                const where = [t(`types.${machine.machineType}`), machine.assetNumber, machine.locationName].filter(Boolean).join(" · ");
                const holds = machine.capacityKg ? t("capacityShown", { kg: Number(machine.capacityKg) }) : "";
                const state =
                  machine.status === "archived" ? (
                    <Badge variant="neutral">{t("archived")}</Badge>
                  ) : machine.available ? (
                    <Badge variant="success" dot>{machine.runningBatch ? t("running", { number: machine.runningBatch }) : t("up")}</Badge>
                  ) : (
                    <Badge variant="danger" dot>{t("downBecause", { reason: machine.downReason ?? "", ticket: machine.ticketNumber ?? "" })}</Badge>
                  );
                return (
                  <li key={machine.id} className={`${RECORD_ROW} ${machine.status === "archived" ? "text-ink-3" : ""}`} data-testid="laundry-machine-row">
                    <RecordLead className="row-span-2 @3xl/records:row-span-1" mark={<IconTile size="sm" icon={<WashingMachine />} tone={broken ? "danger" : "neutral"} />}>
                      <span className="block truncate text-body font-semibold text-ink">{machine.name}</span>
                      <span className="block truncate text-caption font-normal text-ink-3">{where}</span>
                      <RecordFold className="truncate text-caption">{holds}</RecordFold>
                    </RecordLead>
                    <RecordCell end className="text-body text-ink-2">{holds}</RecordCell>
                    <RecordCell>{state}</RecordCell>
                    <RecordEnd className="row-span-1 self-center @3xl/records:justify-end">
                      <span className="@3xl/records:hidden">{state}</span>
                      {(can.update || can.maintenance) && machine.status === "active" && machine.available ? (
                        <Button size="sm" variant="secondary" onClick={() => setBreaking({ id: machine.id, problem: "" })}>{t("breakdown")}</Button>
                      ) : null}
                      {can.manage ? <Button size="sm" variant="ghost" onClick={() => void startDraft(machine)}>{t("edit")}</Button> : null}
                      {can.manage ? (
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => lPost(`/machines/${machine.id}/status`, { status: machine.status === "active" ? "archived" : "active" }))}>
                          {machine.status === "active" ? t("archive") : t("restore")}
                        </Button>
                      ) : null}
                    </RecordEnd>
                  </li>
                );
              })}
            </RecordRows>
          ) : <RecordLoading rows={4} face />}
        </RecordList>
      )}

      {draft ? (
        <FormDialog
          size="sm"
          title={draft.id ? t("edit") : t("add")}
          description={draft.id ? draft.name : undefined}
          onClose={() => setDraft(null)}
          testId="laundry-machine-form"
          foot={
            <>
              <Button variant="secondary" onClick={() => setDraft(null)}>{t("cancel")}</Button>
              <Button disabled={busy || !draft.assetId} onClick={() => void save()}>{t("save")}</Button>
            </>
          }
        >
          <FormSection>
            {draft.id ? null : (
              <FormField id="machine-asset" label={t("asset")} help={assets.length === 0 ? t("noAssets") : undefined}>
                <NativeSelect id="machine-asset" value={draft.assetId} onChange={(event) => setDraft({ ...draft, assetId: event.target.value })}>
                  <option value="">{t("chooseAsset")}</option>
                  {assets.map((asset) => <option key={asset.id} value={asset.id}>{asset.number} · {asset.name}{asset.locationName ? ` · ${asset.locationName}` : ""}</option>)}
                </NativeSelect>
              </FormField>
            )}
            <FormField id="machine-name" label={t("name")}>
              <Input id="machine-name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="machine-type" label={t("type")}>
                <NativeSelect id="machine-type" value={draft.machineType} onChange={(event) => setDraft({ ...draft, machineType: event.target.value as MachineType })}>
                  {LAUNDRY_MACHINE_TYPES.map((type) => <option key={type} value={type}>{t(`types.${type}`)}</option>)}
                </NativeSelect>
              </FormField>
              <FormField id="machine-capacity" label={t("capacity")}>
                <Input id="machine-capacity" inputMode="decimal" value={draft.capacityKg} onChange={(event) => setDraft({ ...draft, capacityKg: event.target.value })} />
              </FormField>
            </div>
            {!draft.id && chosenAsset && !chosenAsset.locationId ? (
              <FormField id="machine-branch" label={t("branch")}>
                <NativeSelect id="machine-branch" value={draft.locationId} onChange={(event) => setDraft({ ...draft, locationId: event.target.value })}>
                  {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                </NativeSelect>
              </FormField>
            ) : null}
            <FormField id="machine-note" label={t("note")}>
              <Input id="machine-note" value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} />
            </FormField>
          </FormSection>
        </FormDialog>
      ) : null}

      {breaking ? (
        <FormDialog
          size="sm"
          title={t("breakdown")}
          onClose={() => setBreaking(null)}
          testId="laundry-breakdown"
          foot={
            <>
              <Button variant="secondary" onClick={() => setBreaking(null)}>{t("cancel")}</Button>
              <Button
                disabled={busy || !breaking.problem.trim()}
                onClick={() =>
                  void run(async () => {
                    await lPost(`/machines/${breaking.id}/breakdown`, { problem: breaking.problem.trim() }, newKey());
                    setBreaking(null);
                  }, t("reported"))
                }
              >
                {t("report")}
              </Button>
            </>
          }
        >
          <FormSection>
            <FormField id="machine-problem" label={t("problem")}>
              <Input id="machine-problem" value={breaking.problem} onChange={(event) => setBreaking({ ...breaking, problem: event.target.value })} />
            </FormField>
          </FormSection>
        </FormDialog>
      ) : null}
    </section>
  );
}

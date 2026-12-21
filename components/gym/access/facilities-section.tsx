"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { ChoiceChips } from "@/components/common/choice-chips";
import { PagePrimary } from "@/components/common/section-page";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar } from "@/components/common/filters-bar";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { Building2 } from "@/components/icons/i/building-2";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { WEEKDAYS, type AccessCan, type Equipment, type Facility } from "@/lib/gym/access-sections";
import { gymGet, gymPost, gymPut, numOrNull, useBranches } from "@/lib/gym/gym-api";
import { DialogActions, DialogFoot, RowMenu } from "../gym-ui";

const KINDS = ["gym_floor", "pool", "sauna", "steam", "studio", "court", "spa", "locker_room", "other"] as const;

/**
 * BT Wave 2 G2 Gym & Club (D-782): facilities (pool, sauna, studio…) by branch with their days, hours and capacity, who is
 * inside now, closed and opened again, removed; and each facility's equipment chosen from the fixed assets (Lane S's
 * maintained assets), one place per machine.
 */
export function FacilitiesSection({ can }: { can: AccessCan }) {
  const t = useTranslations("gym.access.facilities");
  const tc = useTranslations("gym.common");
  const branches = useBranches();
  const [locationId, setLocationId] = useState("");
  const [rows, setRows] = useState<Facility[]>([]);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: "", kind: "pool", capacity: "", opensTime: "06:00", closesTime: "22:00", days: [...WEEKDAYS] as number[] });
  const [equipmentOf, setEquipmentOf] = useState<{ facility: Facility; assets: Equipment[]; chosen: Set<string> } | null>(null);
  const branch = locationId || branches[0]?.id || "";
  const columns: RecordColumn[] = [
    { key: "name", head: t("name"), icon: Building2, width: "minmax(0,1fr)" },
    { key: "hours", head: t("hours"), width: "18rem" },
    { key: "capacity", head: t("capacity"), width: "6rem", end: true },
    { key: "inside", head: t("inside"), width: "5.5rem", end: true },
    { key: "equipment", head: t("equipment"), width: "6rem", end: true },
    { key: "more", width: "3.5rem" },
  ];

  const load = useCallback(async () => {
    if (!branch) return;
    try {
      setRows((await gymGet<{ facilities: Facility[] }>("/access/facilities", { locationId: branch })).facilities);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [branch, t]);
  useEffect(() => void load(), [load]);

  const submit = () =>
    void act(async () => {
      await gymPost("/access/facilities", { name: form.name.trim(), kind: form.kind, locationId: branch, capacity: numOrNull(form.capacity), opensTime: form.opensTime, closesTime: form.closesTime, days: form.days });
      setForm({ ...form, name: "", capacity: "" });
      setAdding(false);
    });
  const hoursText = (row: Facility) => `${row.opensTime}–${row.closesTime} · ${row.days.map((day) => t(`weekdays.${day}`)).join(" ")}`;
  const addButton = can.facilities ? <Button onClick={() => setAdding(true)}>{t("add")}</Button> : null;

  const act = async (run: () => Promise<unknown>) => {
    try {
      await run();
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  const openEquipment = async (facility: Facility) => {
    try {
      const assets = (await gymGet<{ equipment: Equipment[] }>("/access/equipment", { locationId: facility.locationId })).equipment;
      setEquipmentOf({ facility, assets, chosen: new Set(assets.filter((asset) => asset.facilityId === facility.id).map((asset) => asset.id)) });
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  };

  return (
    <section className="space-y-4" data-testid="gym-access-facilities">
      <PagePrimary>{addButton}</PagePrimary>
      {branches.length > 1 ? (
        <FiltersBar>
          <NativeSelect aria-label={t("branch")} value={branch} onChange={(event) => setLocationId(event.target.value)}>
            {branches.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </NativeSelect>
        </FiltersBar>
      ) : null}

      {rows.length === 0 ? (
        <EmptyState kind="empty" icon={<Building2 />} title={t("empty")} />
      ) : (
        <RecordList columns={columns}>
          <RecordRows>
            {rows.map((row) => (
              <li key={row.id}>
                <div className={RECORD_ROW}>
                  <RecordLead>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-body font-semibold text-ink">{row.name}</span>
                      <span className="shrink-0 text-ink-3">· {t(`kinds.${row.kind}`)}</span>
                      {row.status === "closed" ? <Badge variant="neutral" dot>{t("closed")}</Badge> : null}
                    </span>
                    <RecordFold className="truncate text-caption">{hoursText(row)}</RecordFold>
                  </RecordLead>
                  <RecordCell className="text-body text-ink">{hoursText(row)}</RecordCell>
                  <RecordCell end className="text-body text-ink-2">{row.capacity ?? t("noLimit")}</RecordCell>
                  <RecordCell end className="text-body text-ink-2">{row.insideNow}</RecordCell>
                  <RecordCell end className="text-body text-ink-2">{row.equipment}</RecordCell>
                  <RecordEnd>
                    {can.facilities ? (
                      <RowMenu
                        label={tc("actionsFor", { name: row.name })}
                        actions={[
                          { label: t("chooseEquipment"), onSelect: () => void openEquipment(row) },
                          { label: row.status === "closed" ? t("open") : t("close"), onSelect: () => void act(() => gymPut(`/access/facilities/${row.id}`, { status: row.status === "closed" ? "active" : "closed" })) },
                          { label: t("remove"), onSelect: () => void act(() => gymPost(`/access/facilities/${row.id}/remove`)), destructive: true },
                        ]}
                      />
                    ) : null}
                  </RecordEnd>
                </div>
              </li>
            ))}
          </RecordRows>
        </RecordList>
      )}

      {adding ? (
        <FormDialog size="sm" testId="gym-facility-dialog" title={t("addTitle")} onClose={() => setAdding(false)} foot={<DialogFoot formId="gym-facility-form" cancel={t("cancel")} verb={t("add")} onCancel={() => setAdding(false)} disabled={!form.name.trim() || !branch || form.days.length === 0} />}>
          <form id="gym-facility-form" onSubmit={(event) => { event.preventDefault(); submit(); }}>
            <FormSection>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField id="gym-facility-name" label={t("name")} className="sm:col-span-2"><Input id="gym-facility-name" value={form.name} maxLength={120} autoFocus onChange={(event) => setForm({ ...form, name: event.target.value })} /></FormField>
                <FormField id="gym-facility-kind" label={t("kind")}>
                  <NativeSelect id="gym-facility-kind" value={form.kind} onChange={(event) => setForm({ ...form, kind: event.target.value })}>
                    {KINDS.map((kind) => <option key={kind} value={kind}>{t(`kinds.${kind}`)}</option>)}
                  </NativeSelect>
                </FormField>
                <FormField id="gym-facility-capacity" label={t("capacity")}><Input id="gym-facility-capacity" type="number" min={1} value={form.capacity} onChange={(event) => setForm({ ...form, capacity: event.target.value })} /></FormField>
                <FormField id="gym-facility-opens" label={t("opens")}><Input id="gym-facility-opens" type="time" value={form.opensTime} onChange={(event) => setForm({ ...form, opensTime: event.target.value })} /></FormField>
                <FormField id="gym-facility-closes" label={t("closes")}><Input id="gym-facility-closes" type="time" value={form.closesTime} onChange={(event) => setForm({ ...form, closesTime: event.target.value })} /></FormField>
              </div>
              <div className="space-y-1.5">
                <Label>{t("days")}</Label>
                <ChoiceChips label={t("days")} value={form.days} choices={WEEKDAYS.map((day) => ({ value: day, label: t(`weekdays.${day}`) }))} onChange={(days) => setForm({ ...form, days: [...days].sort((a, b) => a - b) })} />
              </div>
            </FormSection>
          </form>
        </FormDialog>
      ) : null}

      {equipmentOf ? (
        <FormDialog size="sm" testId="gym-facility-equipment" title={t("equipmentOf", { name: equipmentOf.facility.name })} onClose={() => setEquipmentOf(null)} foot={
          <DialogActions
            cancel={t("cancel")}
            verb={t("saveEquipment")}
            onCancel={() => setEquipmentOf(null)}
            onConfirm={() => void act(async () => {
              await gymPut(`/access/facilities/${equipmentOf.facility.id}/equipment`, { assetIds: [...equipmentOf.chosen] });
              setEquipmentOf(null);
            })}
          />
        }>
          <FormSection>
            {equipmentOf.assets.length === 0 ? <p className="text-small text-ink-2">{t("noAssets")}</p> : (
              <ul className="divide-y divide-border rounded-field border border-border">
                {equipmentOf.assets.map((asset) => (
                  <li key={asset.id} className="flex min-h-11 items-center gap-3 px-3 py-2">
                    <Checkbox
                      id={`gym-asset-${asset.id}`}
                      checked={equipmentOf.chosen.has(asset.id)}
                      onCheckedChange={(on) => {
                        const chosen = new Set(equipmentOf.chosen);
                        if (on) chosen.add(asset.id);
                        else chosen.delete(asset.id);
                        setEquipmentOf({ ...equipmentOf, chosen });
                      }}
                    />
                    <Label htmlFor={`gym-asset-${asset.id}`} className="min-w-0 flex-1 cursor-pointer">
                      <span className="block truncate text-body text-ink">{asset.name}</span>
                      <span className="block truncate text-caption font-normal text-ink-3">{asset.number}{asset.facilityName && asset.facilityId !== equipmentOf.facility.id ? ` · ${asset.facilityName}` : ""}</span>
                    </Label>
                  </li>
                ))}
              </ul>
            )}
          </FormSection>
        </FormDialog>
      ) : null}
    </section>
  );
}

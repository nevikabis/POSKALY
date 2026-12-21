"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { ChoiceChips } from "@/components/common/choice-chips";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { WEEKDAYS, type AccessCan, type AccessSettings, type Facility, type PlanAccess } from "@/lib/gym/access-sections";
import { gymGet, gymPut, numOrNull, useBranches } from "@/lib/gym/gym-api";
import { DialogFoot } from "../gym-ui";

/**
 * BT Wave 2 G2 Gym & Club (D-782): the gate's settings (refuse a member who owes, the allowance, grace days, the repeat
 * window, when an offline entry is late, when an open visit closes by itself) and each membership plan's access: its
 * weekdays (a weekend plan), time windows (off-peak), branches and facilities, and visits a day. Read with any gym key;
 * changed with `gym.facilities`.
 */
export function SetupSection({ can }: { can: AccessCan }) {
  const t = useTranslations("gym.access.setup");
  const branches = useBranches();
  const [settings, setSettings] = useState<AccessSettings | null>(null);
  const [plans, setPlans] = useState<PlanAccess[]>([]);
  const [facilities, setFacilities] = useState<Facility[]>([]);
  const [editing, setEditing] = useState<PlanAccess | null>(null);

  const load = useCallback(async () => {
    try {
      setSettings(await gymGet<AccessSettings>("/access/settings"));
      setPlans((await gymGet<{ plans: PlanAccess[] }>("/access/plans")).plans);
      setFacilities((await gymGet<{ facilities: Facility[] }>("/access/facilities")).facilities);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [t]);
  useEffect(() => void load(), [load]);

  const save = async (work: () => Promise<unknown>) => {
    try {
      await work();
      toast.success(t("saved"));
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  const columns: RecordColumn[] = [
    { key: "plan", head: t("plan"), width: "minmax(0,1fr)" },
    { key: "days", head: t("days"), width: "minmax(0,1fr)" },
    { key: "hours", head: t("hours"), width: "minmax(0,1fr)" },
    { key: "where", head: t("where"), width: "minmax(0,1.4fr)" },
    { key: "edit", width: "6rem" },
  ];
  const daysText = (plan: PlanAccess) => (plan.days.length === 7 ? t("everyDay") : plan.days.map((day) => t(`weekdays.${day}`)).join(" "));
  const hoursText = (plan: PlanAccess) => (plan.windows.length === 0 ? t("allDay") : plan.windows.map((window) => `${window.start}–${window.end}`).join(", "));
  const whereText = (plan: PlanAccess) => `${plan.locationIds.length === 0 ? t("everyBranch") : t("branches", { count: plan.locationIds.length })}${plan.allFacilities ? "" : ` · ${t("facilitiesCount", { count: plan.facilityIds.length })}`}${plan.visitsPerDay ? ` · ${t("perDay", { count: plan.visitsPerDay })}` : ""}`;

  const toggle = (list: readonly string[], id: string, on: boolean) => (on ? [...new Set([...list, id])] : list.filter((value) => value !== id));

  return (
    <section className="space-y-6" data-testid="gym-access-setup">
      {settings ? (
        <form
          className="space-y-4 rounded-card border border-border bg-card p-4 shadow-card"
          onSubmit={(event) => {
            event.preventDefault();
            void save(() => gymPut("/access/settings", { ...settings, dueAllowance: numOrNull(String(settings.dueAllowance)) ?? 0 }));
          }}
        >
          <h2 className="text-body font-semibold">{t("gateSettings")}</h2>
          <div className="flex items-center gap-2">
            <Checkbox id="gym-setup-deny" disabled={!can.facilities} checked={settings.denyOnDue} onCheckedChange={(checked) => setSettings({ ...settings, denyOnDue: checked === true })} />
            <Label htmlFor="gym-setup-deny" className="cursor-pointer text-small font-normal">{t("denyOnDue")}</Label>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {(["dueAllowance", "graceDays", "repeatScanSeconds", "lateAfterMinutes", "autoCloseHours"] as const).map((key) => (
              <FormField key={key} id={`gym-setup-${key}`} label={t(key)}>
                <Input id={`gym-setup-${key}`} type="number" min={0} disabled={!can.facilities} value={String(settings[key])} onChange={(event) => setSettings({ ...settings, [key]: key === "dueAllowance" ? event.target.value : Number(event.target.value) })} />
              </FormField>
            ))}
          </div>
          {can.facilities ? <div className="flex justify-end border-t border-border pt-4"><Button type="submit">{t("save")}</Button></div> : null}
        </form>
      ) : null}

      <div className="space-y-2">
        <h2 className="text-body font-semibold">{t("planAccess")}</h2>
        <RecordList columns={columns}>
          <RecordRows>
            {plans.map((plan) => (
              <li key={plan.planId}>
                <div className={RECORD_ROW}>
                  <RecordLead>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-body font-semibold text-ink">{plan.planName}</span>
                      {plan.saved ? null : <Badge variant="neutral" dot>{t("open")}</Badge>}
                    </span>
                    <RecordFold className="truncate text-caption">{daysText(plan)} · {hoursText(plan)}</RecordFold>
                  </RecordLead>
                  <RecordCell className="text-body text-ink-2">{daysText(plan)}</RecordCell>
                  <RecordCell className="text-body text-ink-2">{hoursText(plan)}</RecordCell>
                  <RecordCell className="text-body text-ink-2">{whereText(plan)}</RecordCell>
                  <RecordEnd>{can.facilities ? <Button size="sm" variant="secondary" onClick={() => setEditing({ ...plan })}>{t("edit")}</Button> : null}</RecordEnd>
                </div>
              </li>
            ))}
          </RecordRows>
        </RecordList>
      </div>

      {editing ? (
        <FormDialog size="lg" testId="gym-plan-access-form" title={editing.planName} onClose={() => setEditing(null)} foot={<DialogFoot formId="gym-plan-access-edit" cancel={t("cancel")} verb={t("save")} onCancel={() => setEditing(null)} disabled={editing.days.length === 0 || (!editing.allFacilities && editing.facilityIds.length === 0)} />}>
          <form
            id="gym-plan-access-edit"
            onSubmit={(event) => {
              event.preventDefault();
              void save(async () => {
                await gymPut(`/access/plans/${editing.planId}`, { days: editing.days, windows: editing.windows, locationIds: editing.locationIds, allFacilities: editing.allFacilities, facilityIds: editing.facilityIds, visitsPerDay: editing.visitsPerDay });
                setEditing(null);
              });
            }}
          >
            <FormSection title={t("days")}>
              <ChoiceChips label={t("days")} value={editing.days} choices={WEEKDAYS.map((day) => ({ value: day, label: t(`weekdays.${day}`) }))} onChange={(days) => setEditing({ ...editing, days: [...days].sort((a, b) => a - b) })} />
            </FormSection>
            <FormSection title={t("hours")}>
              <p className="text-small text-ink-3">{t("hoursHelp")}</p>
              {editing.windows.map((window, index) => (
                <div key={index} className="grid grid-cols-[1fr_1fr_auto] items-end gap-3">
                  <FormField id={`gym-window-start-${index}`} label={t("start")}><Input id={`gym-window-start-${index}`} type="time" value={window.start} onChange={(event) => setEditing({ ...editing, windows: editing.windows.map((row, at) => (at === index ? { ...row, start: event.target.value } : row)) })} /></FormField>
                  <FormField id={`gym-window-end-${index}`} label={t("end")}><Input id={`gym-window-end-${index}`} type="time" value={window.end} onChange={(event) => setEditing({ ...editing, windows: editing.windows.map((row, at) => (at === index ? { ...row, end: event.target.value } : row)) })} /></FormField>
                  <Button type="button" variant="secondary" onClick={() => setEditing({ ...editing, windows: editing.windows.filter((_, at) => at !== index) })}>{t("removeWindow")}</Button>
                </div>
              ))}
              {editing.windows.length < 6 ? <div><Button type="button" variant="secondary" onClick={() => setEditing({ ...editing, windows: [...editing.windows, { start: "06:00", end: "10:00" }] })}>{t("addWindow")}</Button></div> : null}
            </FormSection>
            <FormSection title={t("where")}>
              <p className="text-small text-ink-3">{t("branchesHelp")}</p>
              <ChoiceChips label={t("where")} value={editing.locationIds} choices={branches.map((row) => ({ value: row.id, label: row.name }))} onChange={(ids) => setEditing({ ...editing, locationIds: ids })} />
              <div className="flex items-center gap-2">
                <Checkbox id="gym-plan-all-facilities" checked={editing.allFacilities} onCheckedChange={(checked) => setEditing({ ...editing, allFacilities: checked === true })} />
                <Label htmlFor="gym-plan-all-facilities" className="cursor-pointer text-small font-normal">{t("allFacilities")}</Label>
              </div>
              {!editing.allFacilities ? (
                <ul className="divide-y divide-border rounded-field border border-border">
                  {facilities.map((facility) => (
                    <li key={facility.id} className="flex min-h-11 items-center gap-3 px-3 py-2">
                      <Checkbox id={`gym-plan-facility-${facility.id}`} checked={editing.facilityIds.includes(facility.id)} onCheckedChange={(checked) => setEditing({ ...editing, facilityIds: toggle(editing.facilityIds, facility.id, checked === true) })} />
                      <Label htmlFor={`gym-plan-facility-${facility.id}`} className="min-w-0 flex-1 cursor-pointer font-normal">{facility.name} <span className="text-ink-3">{facility.locationName}</span></Label>
                    </li>
                  ))}
                </ul>
              ) : null}
            </FormSection>
            <FormSection>
              <FormField id="gym-plan-visits" label={t("visitsPerDay")}>
                <NativeSelect id="gym-plan-visits" value={editing.visitsPerDay === null ? "" : String(editing.visitsPerDay)} onChange={(event) => setEditing({ ...editing, visitsPerDay: event.target.value ? Number(event.target.value) : null })}>
                  <option value="">{t("noLimit")}</option>
                  {[1, 2, 3, 4].map((count) => <option key={count} value={count}>{count}</option>)}
                </NativeSelect>
              </FormField>
            </FormSection>
          </form>
        </FormDialog>
      ) : null}
    </section>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { FormActionBar } from "@/components/common/action-bar";
import { EmptyState } from "@/components/common/empty-state";
import { FormField } from "@/components/common/form-dialog";
import { SettingsCard } from "@/components/common/form-layout";
import { ToggleRow } from "@/components/common/toggle-row";
import { ProductField } from "./product-field";
import { UnitInput } from "@/components/gym/gym-ui";
import { Car } from "@/components/icons/i/car";
import { X } from "@/components/icons/i/x";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { apGet, apPut, num, type Fitment, type VehicleModel } from "@/lib/auto-parts/auto-parts-api";
import { useCurrency } from "@/providers/currency-provider";
import type { AutoPartsCan } from "./auto-parts-page";

/**
 * POS-107 3C (design 4.8, "By part"): choose a part and see the vehicles it fits, one row each with a Checked switch. The rows and the
 * part's core deposit rule are saved together, as before; the Save bar shows once something changed. A vehicle added here counts as
 * "Not checked" until someone switches it on.
 */

interface FitRow {
  vehicleModelId: string;
  label: string;
  verified: boolean;
  source: string;
  position: string;
}
interface CoreRule {
  amount: string;
  returnDays: string;
  active: boolean;
}
type Part = { id: string; name: string };

const NO_RULE: CoreRule = { amount: "", returnDays: "", active: false };
const rowOf = (fit: Fitment): FitRow => ({ vehicleModelId: fit.vehicleModel.id, label: fit.vehicleModel.label, verified: fit.verified, source: fit.source, position: fit.position ?? "" });

export function FitmentPanel({ can, models, cores }: { can: AutoPartsCan; models: readonly VehicleModel[]; cores: boolean }) {
  const t = useTranslations("autoParts.fitment");
  const { currency } = useCurrency();
  const { confirm } = useConfirmation();
  const [part, setPart] = useState<Part | null>(null);
  const [rows, setRows] = useState<FitRow[] | null>(null);
  const [rule, setRule] = useState<CoreRule>(NO_RULE);
  const [saved, setSaved] = useState("");
  const [failure, setFailure] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const editable = can.editCatalogue;
  const snapshot = JSON.stringify({ rows, rule });
  const dirty = rows !== null && snapshot !== saved;

  // The part's fitment and (cores on) its core rule; a rule that can't be read is none. A promise chain: no state is set
  // before the answer (the effect below calls it).
  const load = useCallback(
    (target: Part, live: () => boolean): Promise<void> =>
      Promise.all([
        apGet<{ fitments: Fitment[] }>(`/fitments/products/${target.id}`),
        cores
          ? apGet<{ amount: string | null; returnDays: number | null; active: boolean }>(`/cores/rules/${target.id}`).then(
              (found): CoreRule => ({ amount: found.amount ? String(num(found.amount)) : "", returnDays: found.returnDays ? String(found.returnDays) : "", active: found.active }),
              () => NO_RULE,
            )
          : Promise.resolve(NO_RULE),
      ]).then(
        ([answer, next]) => {
          if (!live()) return;
          const list = answer.fitments.map(rowOf);
          setRows(list);
          setRule(next);
          setSaved(JSON.stringify({ rows: list, rule: next }));
        },
        (error: unknown) => {
          if (live()) setFailure(error);
        },
      ),
    [cores],
  );

  useEffect(() => {
    if (!part) return;
    let alive = true;
    void load(part, () => alive);
    return () => {
      alive = false;
    };
  }, [part, load]);

  const choose = async (next: Part | null) => {
    if (dirty && !(await confirm({ title: t("leaveTitle"), description: t("leaveText"), confirmText: t("leaveVerb"), cancelText: t("keepEditing") }))) return;
    setRows(null);
    setFailure(null);
    setPart(next);
    if (!next) {
      setRows(null);
      setSaved("");
    }
  };

  const save = async () => {
    if (!part || !rows) return;
    setSaving(true);
    try {
      await apPut(`/fitments/products/${part.id}`, { fitments: rows.map((row) => ({ vehicleModelId: row.vehicleModelId, verified: row.verified, source: row.source, position: row.position.trim() || null })) });
      if (cores) await apPut(`/cores/rules/${part.id}`, rule.active && rule.amount ? { amount: rule.amount, returnDays: rule.returnDays ? Number(rule.returnDays) : null, active: true } : { amount: null });
      setSaved(snapshot);
      toast.success(t("saved", { name: part.name }));
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setSaving(false);
    }
  };

  const change = (index: number, patch: Partial<FitRow>) => setRows((now) => now && now.map((row, at) => (at === index ? { ...row, ...patch } : row)));
  const addable = models.filter((model) => !rows?.some((row) => row.vehicleModelId === model.id));

  return (
    <section className="space-y-4" data-testid="auto-parts-fitment">
      <FormField id="auto-parts-fitment-part" label={t("pickLabel")}>
        <ProductField value={part} onChange={(next) => void choose(next)} placeholder={t("pickPart")} />
      </FormField>
      {!part ? (
        <EmptyState kind="empty" icon={<Car />} title={t("pickTitle")} description={t("pickText")} />
      ) : failure ? (
        <EmptyState kind="error" title={t("loadFailed")} failure={failure} onRetry={() => { setRows(null); setFailure(null); void load(part, () => true); }} retryLabel={t("retry")} />
      ) : !rows ? (
        <div className="space-y-2" aria-busy="true">
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-11 w-full" />
        </div>
      ) : (
        <>
          <div className="rounded-card border border-border bg-card shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
              <h3 className="min-w-0 truncate text-body font-semibold text-ink">{t("vehiclesOf")}</h3>
              {editable ? (
                <SearchableSelect
                  modal
                  className="w-full sm:w-64"
                  ariaLabel={t("addVehicle")}
                  placeholder={t("addVehicle")}
                  searchPlaceholder={t("searchVehicle")}
                  emptyText={t("noVehicleLeft")}
                  value=""
                  options={addable.map((model) => ({ value: model.id, label: model.label }))}
                  onValueChange={(id) => {
                    const model = models.find((item) => item.id === id);
                    if (model) setRows((now) => [...(now ?? []), { vehicleModelId: model.id, label: model.label, verified: false, source: "manual", position: "" }]);
                  }}
                />
              ) : null}
            </div>
            {rows.length === 0 ? (
              <p className="px-3 py-6 text-center text-small text-ink-3">{t("none")}</p>
            ) : (
              <ul className="divide-y divide-border">
                {rows.map((row, index) => (
                  <li key={row.vehicleModelId} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5" data-testid="auto-parts-fitment-row">
                    <span className="min-w-0 flex-1 basis-56 truncate text-body text-ink">{row.label}</span>
                    <Input className="h-9 w-full sm:w-40" aria-label={t("positionFor", { name: row.label })} placeholder={t("position")} value={row.position} maxLength={40} disabled={!editable} onChange={(event) => change(index, { position: event.target.value })} />
                    <label className="flex w-32 items-center gap-2 text-small text-ink-2">
                      <Switch checked={row.verified} disabled={!editable} aria-label={t("checkedFor", { name: row.label })} onCheckedChange={(checked) => change(index, { verified: checked })} />
                      {row.verified ? t("checked") : t("notChecked")}
                    </label>
                    {editable ? (
                      <IconButton label={t("removeFor", { name: row.label })} onClick={() => setRows((now) => now && now.filter((_, at) => at !== index))}>
                        <X aria-hidden />
                      </IconButton>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {cores ? (
            <SettingsCard title={t("coreTitle")} description={t("coreText")}>
              <ToggleRow title={t("hasCore")} checked={rule.active} disabled={!editable} onCheckedChange={(checked) => setRule({ ...rule, active: checked })} />
              {rule.active ? (
                <div className="grid gap-4 py-4 sm:grid-cols-2">
                  <FormField id="auto-parts-core-amount" label={t("coreAmount")}>
                    <UnitInput id="auto-parts-core-amount" unit={currency.code} inputMode="decimal" disabled={!editable} value={rule.amount} onChange={(event) => setRule({ ...rule, amount: event.target.value.replace(/[^\d.]/g, "") })} />
                  </FormField>
                  <FormField id="auto-parts-core-days" label={t("coreDays")} help={t("coreDaysHelp")}>
                    <UnitInput id="auto-parts-core-days" unit={t("unitDays")} inputMode="numeric" disabled={!editable} value={rule.returnDays} onChange={(event) => setRule({ ...rule, returnDays: event.target.value.replace(/\D/g, "") })} />
                  </FormField>
                </div>
              ) : null}
            </SettingsCard>
          ) : null}
          {editable ? <FormActionBar mode="edit" dirty={dirty} saving={saving} note={t("unsaved")} saveLabel={t("save")} cancelLabel={t("discard")} onSave={() => void save()} onCancel={() => { const back = JSON.parse(saved) as { rows: FitRow[]; rule: CoreRule }; setRows(back.rows); setRule(back.rule); }} /> : null}
        </>
      )}
    </section>
  );
}

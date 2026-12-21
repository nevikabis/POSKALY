"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { SettingsCard } from "@/components/common/form-layout";
import { ToggleRow } from "@/components/common/toggle-row";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CurrencyInput } from "@/components/ui/currency-input";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { lGet, lPost, lPut, type LaundrySettings, type Route } from "@/lib/laundry/laundry-api";
import { LAUNDRY_DEPARTMENTS, type LaundryDepartment } from "@/lib/laundry/laundry-sections";
import { useCurrency } from "@/providers/currency-provider";

/**
 * BT L Laundry (D-780): the laundry settings (the minimum order per job and its line's text, QC before hand over) and the
 * service routes (each service's departments in order; a garment keeps the route it was given at intake).
 * BT L2 (D-783): + the pickup and delivery charges, the free-over amount and the charge line's text.
 */
export function SettingsSection() {
  const t = useTranslations("laundry.settings");
  const tDept = useTranslations("laundry.departments");
  const { currency } = useCurrency();
  const [settings, setSettings] = useState<LaundrySettings | null>(null);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [draft, setDraft] = useState<{ id: string | null; name: string; stages: LaundryDepartment[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [loaded, list] = await Promise.all([lGet<LaundrySettings>("/settings"), lGet<{ routes: Route[] }>("/routes", { includeArchived: "1" })]);
      setSettings(loaded);
      setRoutes(list.routes);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [t]);
  useEffect(() => void load(), [load]);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      await load();
      toast.success(t("saved"));
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  /** A money setting, its currency at the start of the field. */
  const money = (key: "minimumOrder" | "pickupCharge" | "deliveryCharge" | "freeDeliveryOver" | "riderCashLimit", label: string, value: string, onChange: (value: string) => void) => (
    <FormField id={`laundry-setting-${key}`} label={label}>
      <CurrencyInput id={`laundry-setting-${key}`} type="text" currencySymbol={currency.code} inputMode="decimal" value={value} onChange={(event) => onChange(event.target.value)} />
    </FormField>
  );

  return (
    <div className="space-y-4" data-testid="laundry-settings">
      {settings ? (
        <>
          <SettingsCard title={t("cardOrders")}>
            <div className="grid gap-4 py-4 sm:grid-cols-2">
              {money("minimumOrder", t("minimum"), settings.minimumOrder, (value) => setSettings({ ...settings, minimumOrder: value }))}
              <FormField id="laundry-setting-minimumLabel" label={t("minimumLabel")}>
                <Input id="laundry-setting-minimumLabel" value={settings.minimumLabel} onChange={(event) => setSettings({ ...settings, minimumLabel: event.target.value })} />
              </FormField>
            </div>
            <ToggleRow title={t("qcRequired")} checked={settings.qcRequired} onCheckedChange={(checked) => setSettings({ ...settings, qcRequired: checked })} />
          </SettingsCard>
          <SettingsCard title={t("cardDelivery")}>
            <div className="grid gap-4 py-4 sm:grid-cols-2">
              {money("pickupCharge", t("pickupCharge"), settings.pickupCharge, (value) => setSettings({ ...settings, pickupCharge: value }))}
              {money("deliveryCharge", t("deliveryCharge"), settings.deliveryCharge, (value) => setSettings({ ...settings, deliveryCharge: value }))}
              {money("freeDeliveryOver", t("freeDeliveryOver"), settings.freeDeliveryOver ?? "", (value) => setSettings({ ...settings, freeDeliveryOver: value || null }))}
              <FormField id="laundry-setting-deliveryLabel" label={t("deliveryLabel")}>
                <Input id="laundry-setting-deliveryLabel" value={settings.deliveryLabel} onChange={(event) => setSettings({ ...settings, deliveryLabel: event.target.value })} />
              </FormField>
            </div>
            {/* BT L3 (D-787): when the door code goes to the customer; the rider cash warning. */}
            <div className="py-4">
              <FormField id="laundry-setting-codeSendAt" label={t("codeSendAt")} className="sm:max-w-sm">
                <NativeSelect id="laundry-setting-codeSendAt" value={settings.codeSendAt} onChange={(event) => setSettings({ ...settings, codeSendAt: event.target.value as LaundrySettings["codeSendAt"] })}>
                  <option value="booking">{t("codeSendAtBooking")}</option>
                  <option value="out">{t("codeSendAtOut")}</option>
                </NativeSelect>
              </FormField>
            </div>
          </SettingsCard>
          <SettingsCard title={t("cardCash")}>
            <div className="grid gap-4 py-4 sm:grid-cols-2">
              {money("riderCashLimit", t("riderCashLimit"), settings.riderCashLimit ?? "", (value) => setSettings({ ...settings, riderCashLimit: value || null }))}
              <FormField id="laundry-setting-riderCashHours" label={t("riderCashHours")}>
                <Input id="laundry-setting-riderCashHours" inputMode="numeric" value={settings.riderCashHours ?? ""} onChange={(event) => setSettings({ ...settings, riderCashHours: Number(event.target.value.replace(/[^0-9]/g, "")) || null })} />
              </FormField>
            </div>
          </SettingsCard>
          <div className="flex justify-end">
            <Button
              disabled={busy}
              onClick={() =>
                void run(() =>
                  lPut("/settings", {
                    minimumOrder: settings.minimumOrder || "0",
                    minimumLabel: settings.minimumLabel,
                    qcRequired: settings.qcRequired,
                    pickupCharge: settings.pickupCharge || "0",
                    deliveryCharge: settings.deliveryCharge || "0",
                    freeDeliveryOver: settings.freeDeliveryOver?.trim() ? settings.freeDeliveryOver.trim() : null,
                    deliveryLabel: settings.deliveryLabel,
                    codeSendAt: settings.codeSendAt,
                    riderCashLimit: settings.riderCashLimit?.trim() ? settings.riderCashLimit.trim() : null,
                    riderCashHours: settings.riderCashHours ?? null,
                  }),
                )
              }
            >
              {t("save")}
            </Button>
          </div>
        </>
      ) : null}

      <SettingsCard title={t("routes")}>
        {routes.map((route) => (
          <div key={route.id} className="flex items-start justify-between gap-3 py-3" data-testid="laundry-route-row">
            <div className="min-w-0 space-y-1">
              <p className="flex flex-wrap items-center gap-2 text-body font-semibold text-ink">
                {route.name}
                {route.status === "archived" ? <Badge variant="neutral">{t("archived")}</Badge> : null}
              </p>
              <p className="text-small text-ink-2">{route.stages.map((stage) => tDept(stage)).join(" → ")}</p>
            </div>
            <span className="flex shrink-0 gap-1">
              <Button size="sm" variant="ghost" onClick={() => setDraft({ id: route.id, name: route.name, stages: [...route.stages] })}>{t("edit")}</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => lPost(`/routes/${route.id}/status`, { status: route.status === "active" ? "archived" : "active" }))}>{route.status === "active" ? t("archive") : t("restore")}</Button>
            </span>
          </div>
        ))}
        <div className="py-3">
          <Button variant="secondary" onClick={() => setDraft({ id: null, name: "", stages: ["sorting", "wash", "qc", "packing"] })}>{t("addRoute")}</Button>
        </div>
      </SettingsCard>

      {draft ? (
        <FormDialog
          size="sm"
          title={draft.id ? t("edit") : t("addRoute")}
          onClose={() => setDraft(null)}
          testId="laundry-route-form"
          foot={
            <>
              <Button variant="secondary" onClick={() => setDraft(null)}>{t("cancel")}</Button>
              <Button
                disabled={busy || !draft.name.trim() || draft.stages.length === 0}
                onClick={() =>
                  void run(async () => {
                    const body = { name: draft.name.trim(), stages: draft.stages };
                    if (draft.id) await lPut(`/routes/${draft.id}`, body);
                    else await lPost("/routes", body);
                    setDraft(null);
                  })
                }
              >
                {t("save")}
              </Button>
            </>
          }
        >
          <FormSection>
            <FormField id="laundry-route-name" label={t("routeName")}>
              <Input id="laundry-route-name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
            </FormField>
            <p className="text-small text-ink-2">{draft.stages.map((stage) => tDept(stage)).join(" → ") || t("noStages")}</p>
            <div className="flex flex-wrap gap-2">
              {LAUNDRY_DEPARTMENTS.map((key) => (
                <Button key={key} size="sm" variant={draft.stages.includes(key) ? "default" : "secondary"} onClick={() => setDraft({ ...draft, stages: draft.stages.includes(key) ? draft.stages.filter((stage) => stage !== key) : [...draft.stages, key] })}>
                  {tDept(key)}
                </Button>
              ))}
            </div>
          </FormSection>
        </FormDialog>
      ) : null}
    </div>
  );
}

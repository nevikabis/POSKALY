"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { num } from "@/lib/hotel/hotel-api";
import { readFolioTaxGroups, readHotelBilling, saveFolioTaxMap, saveServiceCharge, type FolioTaxKey, SERVICE_CHARGE_SCOPES, type HotelBilling, type ServiceChargeScope } from "@/lib/hotel/hotel-billing-api";

/**
 * HC lane B (D-811, HC-05, Q1, Q13): Hotel settings' billing card. The service charge is the shop's own (off to start; a
 * percent of the room's lines, food and drink, or both; VAT is worked on the total with it). The folio tax map (which tax
 * group each kind of folio line is sold in) is tax configuration: Posify has no console, so whoever may edit tax settings
 * sets it here (`canTax`); anyone else only sees it.
 */
export function BillingSettingsCard({ canSetup, canTax }: { canSetup: boolean; canTax: boolean }) {
  const t = useTranslations("hotel.billing");
  const [billing, setBilling] = useState<HotelBilling | null>(null);
  const [percent, setPercent] = useState("0");
  const [scope, setScope] = useState<ServiceChargeScope>("off");
  const [groups, setGroups] = useState<Array<{ id: string; name: string }>>([]);
  const [taxDraft, setTaxDraft] = useState<Partial<Record<FolioTaxKey, string | null>>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    Promise.all([readHotelBilling(), canTax ? readFolioTaxGroups() : null])
      .then(([read, tax]) => {
        setGroups(tax?.groups ?? []);
        setBilling(read);
        setPercent(String(read.serviceChargePercent));
        setScope(read.serviceChargeOn);
      })
      .catch((error) => toast.error(describeApiError(error, t("loadFailed"))));
  }, [canTax, t]);
  const save = async () => {
    setBusy(true);
    try {
      const saved = await saveServiceCharge({ serviceChargeOn: scope, serviceChargePercent: scope === "off" ? "0" : percent.trim() || "0" });
      setBilling(saved);
      setPercent(String(saved.serviceChargePercent));
      setScope(saved.serviceChargeOn);
      toast.success(t("saved"));
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };
  const saveTax = async () => {
    setBusy(true);
    try {
      setBilling(await saveFolioTaxMap(taxDraft));
      setTaxDraft({});
      toast.success(t("saved"));
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };
  if (!billing) return null;
  return (
    <section className="space-y-3 rounded-card border border-border bg-card p-4 shadow-card" data-testid="hotel-billing-settings">
      <h3 className="text-body font-semibold text-ink">{t("title")}</h3>
      {canSetup ? <>
      <label className="flex items-center justify-between gap-4">
        <span>{t("serviceChargeOn")}</span>
        <NativeSelect className="w-48" value={scope} onChange={(event) => setScope(event.target.value as ServiceChargeScope)}>
          {SERVICE_CHARGE_SCOPES.map((entry) => (
            <option key={entry} value={entry}>
              {t(`scopes.${entry}`)}
            </option>
          ))}
        </NativeSelect>
      </label>
      {scope !== "off" ? (
        <label className="flex items-center justify-between gap-4">
          <span>{t("serviceChargePercent")}</span>
          <Input className="w-28" inputMode="decimal" value={percent} onChange={(event) => setPercent(event.target.value)} />
        </label>
      ) : null}
      <p className="text-ink-3">{t("serviceChargeHint")}</p>
      <div className="flex justify-end">
        <Button disabled={busy || (scope !== "off" && !(num(percent) > 0 && num(percent) <= 100))} onClick={() => void save()}>
          {t("save")}
        </Button>
      </div>
      </> : null}
      <div className="space-y-1">
        <h4 className="font-medium">{t("taxMapTitle")}</h4>
        {/* Hotel T5 (QA §7): with no tax group in the shop every line is sold at no VAT; say so, and where they are made. */}
        {canTax && groups.length === 0 ? (
          <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-ink-2" role="status" data-testid="hotel-tax-map-no-groups">
            {t("noTaxGroups")}{" "}
            <Link href="/settings/tax" className="underline">{t("noTaxGroupsLink")}</Link>
          </p>
        ) : null}
        <dl className="grid grid-cols-1 gap-y-2">
          {billing.taxMap.map((entry) => (
            <div key={entry.key} className="flex items-center justify-between gap-4">
              <dt className="text-ink-3">{t(`taxKeys.${entry.key}`)}</dt>
              <dd>{canTax ? (
                <NativeSelect className="w-64 shrink-0" aria-label={t("taxKeys." + entry.key)} value={(entry.key in taxDraft ? taxDraft[entry.key] : entry.groupId) ?? ""} onChange={(event) => setTaxDraft({ ...taxDraft, [entry.key]: event.target.value || null })}>
                  <option value="">{t("taxDefault")}</option>
                  <option value="none">{t("taxFree")}</option>
                  {groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
                </NativeSelect>
              ) : entry.groupId === null ? t("taxDefault") : entry.groupName === "none" ? t("taxFree") : (entry.groupName ?? t("taxUnknown"))}</dd>
            </div>
          ))}
        </dl>
        {canTax ? <div className="flex justify-end pt-2"><Button disabled={busy || !Object.keys(taxDraft).length} onClick={() => void saveTax()}>{t("save")}</Button></div> : null}
      </div>
    </section>
  );
}

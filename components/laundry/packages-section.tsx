"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { PagePrimary } from "@/components/common/section-page";
import { Package } from "@/components/icons/i/package";
import { CustomerPicker, type PickedCustomer } from "@/components/jobs/job-pickers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { lGet, lPost, lPut, type LaundryPackage } from "@/lib/laundry/laundry-api";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import type { LaundryCan } from "./laundry-page";

/**
 * BT L Laundry (D-780): household, hotel and corporate packages (a minimum order of their own, 0 waives it, and a rate card
 * per service), and a customer's laundry profile: their package, starch, fold or hanger, default service and their address
 * book.
 */

interface Draft {
  id: string | null;
  name: string;
  kind: LaundryPackage["kind"];
  minimumOrder: string;
  rates: Array<{ service: string; price: string }>;
  note: string;
}

interface CustomerProfile {
  customerId: string;
  package: { id: string; name: string } | null;
  starch: string | null;
  finish: string | null;
  defaultService: string | null;
  note: string | null;
  addresses: Array<{ id: string; label: string; address: string; area: string | null; phone: string | null }>;
}

const blank = (): Draft => ({ id: null, name: "", kind: "household", minimumOrder: "", rates: [{ service: "", price: "" }], note: "" });

export function PackagesSection({ can }: { can: LaundryCan }) {
  const t = useTranslations("laundry.packages");
  const formatMoney = useCurrencyFormatter();
  const money = (amount: string) => formatMoney(Number(amount));
  const [packages, setPackages] = useState<LaundryPackage[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const [profile, setProfile] = useState<CustomerProfile | null>(null);
  const [address, setAddress] = useState({ label: "", address: "", area: "", phone: "" });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setPackages((await lGet<{ packages: LaundryPackage[] }>("/packages")).packages);
    } catch (error) {
      setPackages([]);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [t]);
  useEffect(() => void load(), [load]);

  const loadProfile = async (picked: PickedCustomer | null) => {
    setCustomer(picked);
    setProfile(null);
    if (!picked) return;
    try {
      setProfile(await lGet<CustomerProfile>(`/customers/${picked.id}`));
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  };

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      await load();
      if (customer) setProfile(await lGet<CustomerProfile>(`/customers/${customer.id}`));
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      const body = {
        name: draft!.name.trim(),
        kind: draft!.kind,
        minimumOrder: draft!.minimumOrder.trim() ? draft!.minimumOrder.trim() : null,
        rates: draft!.rates.filter((rate) => rate.service.trim() && rate.price.trim()).map((rate) => ({ service: rate.service.trim(), price: rate.price.trim() })),
        note: draft!.note.trim() || null,
      };
      if (draft!.id) await lPut(`/packages/${draft!.id}`, body);
      else await lPost("/packages", body);
      setDraft(null);
    });

  const saveProfile = (patch: Record<string, unknown>) => run(() => lPut(`/customers/${customer!.id}`, patch));

  const columns: RecordColumn[] = [
    { key: "package", head: t("heads.package"), icon: Package, width: "minmax(0,1fr)" },
    { key: "minimum", head: t("heads.minimum"), width: "10rem", end: true },
    { key: "members", head: t("heads.members"), width: "7rem", end: true },
    { key: "act", head: <span className="sr-only">{t("heads.act")}</span>, width: "auto" },
  ];
  const minimumText = (pack: LaundryPackage) => (pack.minimumOrder === null ? t("shopMinimum") : t("minimumIs", { amount: money(pack.minimumOrder) }));

  return (
    <div className="grid gap-6 lg:grid-cols-2" data-testid="laundry-packages">
      <PagePrimary>{can.manage ? <Button onClick={() => setDraft(blank())}>{t("add")}</Button> : null}</PagePrimary>
      <section className="min-w-0 space-y-4">
        {packages && packages.length === 0 ? (
          <EmptyState kind="empty" icon={<Package />} title={t("empty")} description={t("emptyText")} />
        ) : (
          <RecordList columns={columns} aria-busy={!packages}>
            {packages ? (
              <RecordRows>
                {packages.map((pack) => (
                  <li key={pack.id} className={`${RECORD_ROW} ${pack.status === "archived" ? "text-ink-3" : ""}`}>
                    <RecordLead className="row-span-2 @3xl/records:row-span-1">
                      <span className="flex items-center gap-2 truncate text-body font-semibold text-ink">{pack.name}{pack.status === "archived" ? <Badge variant="neutral">{t("archived")}</Badge> : null}</span>
                      <span className="block truncate text-caption font-normal text-ink-3">{t(`kinds.${pack.kind}`)} · {pack.rates.map((rate) => `${rate.service} ${money(rate.price)}`).join(" · ")}</span>
                      <RecordFold className="truncate text-caption">{minimumText(pack)} · {t("members", { count: pack.members })}</RecordFold>
                    </RecordLead>
                    <RecordCell end className="text-ink-2">{minimumText(pack)}</RecordCell>
                    <RecordCell end className="text-ink-2">{t("members", { count: pack.members })}</RecordCell>
                    <RecordEnd className="row-span-1 self-center @3xl/records:justify-end">
                      {can.manage ? (
                        <>
                          <Button size="sm" variant="ghost" onClick={() => setDraft({ id: pack.id, name: pack.name, kind: pack.kind, minimumOrder: pack.minimumOrder ?? "", rates: pack.rates.length ? pack.rates : [{ service: "", price: "" }], note: pack.note ?? "" })}>{t("edit")}</Button>
                          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => lPost(`/packages/${pack.id}/status`, { status: pack.status === "active" ? "archived" : "active" }))}>{pack.status === "active" ? t("archive") : t("restore")}</Button>
                        </>
                      ) : null}
                    </RecordEnd>
                  </li>
                ))}
              </RecordRows>
            ) : <RecordLoading rows={4} />}
          </RecordList>
        )}
      </section>

      <Card className="min-w-0 self-start" data-testid="laundry-customer-profile">
        <CardHeader><CardTitle>{t("customer")}</CardTitle></CardHeader>
        <CardContent className="space-y-3">
        <CustomerPicker value={customer} onChange={(picked) => void loadProfile(picked)} />
        {profile ? (
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-3">
              <NativeSelect aria-label={t("package")} value={profile.package?.id ?? ""} disabled={!can.editCustomers} onChange={(event) => void saveProfile({ packageId: event.target.value || null })}>
                <option value="">{t("noPackage")}</option>
                {(packages ?? []).filter((pack) => pack.status === "active").map((pack) => <option key={pack.id} value={pack.id}>{pack.name}</option>)}
              </NativeSelect>
              <NativeSelect aria-label={t("starch")} value={profile.starch ?? ""} disabled={!can.editCustomers} onChange={(event) => void saveProfile({ starch: event.target.value || null })}>
                <option value="">{t("starchAny")}</option>
                {(["none", "light", "medium", "heavy"] as const).map((level) => <option key={level} value={level}>{t(`starchLevels.${level}`)}</option>)}
              </NativeSelect>
              <NativeSelect aria-label={t("finish")} value={profile.finish ?? ""} disabled={!can.editCustomers} onChange={(event) => void saveProfile({ finish: event.target.value || null })}>
                <option value="">{t("finishAny")}</option>
                <option value="fold">{t("fold")}</option>
                <option value="hanger">{t("hanger")}</option>
              </NativeSelect>
            </div>
            <ul className="text-small">
              {profile.addresses.map((entry) => (
                <li key={entry.id} className="flex items-center justify-between">
                  <span><strong>{entry.label}</strong> · {entry.address}{entry.area ? `, ${entry.area}` : ""}{entry.phone ? ` · ${entry.phone}` : ""}</span>
                  {can.editCustomers ? <Button size="sm" variant="ghost" onClick={() => void run(() => lPost(`/customers/${profile.customerId}/addresses/${entry.id}/status`, { status: "archived" }))}>{t("archive")}</Button> : null}
                </li>
              ))}
            </ul>
            {can.editCustomers ? (
              <div className="grid gap-2 sm:grid-cols-4">
                <Input aria-label={t("addressLabel")} placeholder={t("addressLabel")} value={address.label} onChange={(event) => setAddress({ ...address, label: event.target.value })} />
                <Input aria-label={t("address")} placeholder={t("address")} value={address.address} onChange={(event) => setAddress({ ...address, address: event.target.value })} />
                <Input aria-label={t("area")} placeholder={t("area")} value={address.area} onChange={(event) => setAddress({ ...address, area: event.target.value })} />
                <Button
                  size="sm"
                  disabled={busy || !address.label.trim() || !address.address.trim()}
                  onClick={() =>
                    void run(async () => {
                      await lPost(`/customers/${profile.customerId}/addresses`, { label: address.label.trim(), address: address.address.trim(), area: address.area.trim() || null, phone: address.phone.trim() || null });
                      setAddress({ label: "", address: "", area: "", phone: "" });
                    })
                  }
                >
                  {t("addAddress")}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
        </CardContent>
      </Card>
      {draft ? (
        <FormDialog
          size="lg"
          title={draft.id ? t("edit") : t("add")}
          onClose={() => setDraft(null)}
          testId="laundry-package-form"
          foot={
            <>
              <Button variant="secondary" onClick={() => setDraft(null)}>{t("cancel")}</Button>
              <Button disabled={busy || !draft.name.trim()} onClick={() => void save()}>{t("save")}</Button>
            </>
          }
        >
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-3">
              <FormField id="package-name" label={t("name")}>
                <Input id="package-name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
              </FormField>
              <FormField id="package-kind" label={t("kind")}>
                <NativeSelect id="package-kind" value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as Draft["kind"] })}>
                  {(["household", "hotel", "corporate"] as const).map((kind) => <option key={kind} value={kind}>{t(`kinds.${kind}`)}</option>)}
                </NativeSelect>
              </FormField>
              <FormField id="package-minimum" label={t("minimum")}>
                <Input id="package-minimum" inputMode="decimal" value={draft.minimumOrder} onChange={(event) => setDraft({ ...draft, minimumOrder: event.target.value })} />
              </FormField>
            </div>
          </FormSection>
          <FormSection action={<Button size="sm" variant="secondary" onClick={() => setDraft({ ...draft, rates: [...draft.rates, { service: "", price: "" }] })}>{t("addRate")}</Button>}>
            {draft.rates.map((rate, index) => (
              <div key={index} className="grid gap-4 sm:grid-cols-2">
                <FormField id={`package-service-${index}`} label={t("service")}>
                  <Input id={`package-service-${index}`} value={rate.service} onChange={(event) => setDraft({ ...draft, rates: draft.rates.map((row, at) => (at === index ? { ...row, service: event.target.value } : row)) })} />
                </FormField>
                <FormField id={`package-price-${index}`} label={t("price")}>
                  <Input id={`package-price-${index}`} inputMode="decimal" value={rate.price} onChange={(event) => setDraft({ ...draft, rates: draft.rates.map((row, at) => (at === index ? { ...row, price: event.target.value } : row)) })} />
                </FormField>
              </div>
            ))}
          </FormSection>
          <FormSection>
            <FormField id="package-note" label={t("note")}>
              <Input id="package-note" value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} />
            </FormField>
          </FormSection>
        </FormDialog>
      ) : null}
    </div>
  );
}

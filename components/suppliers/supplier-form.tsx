"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { AdminFormStickyHeader } from "@/components/common/admin-form-sticky-header";
import { FormActionBar } from "@/components/common/action-bar";
import { FormLayout, FormSection, SettingsCard } from "@/components/common/form-layout";
import { ToggleRow } from "@/components/common/toggle-row";
import { AddressFields, addressBody, addressValueOf, type AddressValue } from "@/components/parties/address-fields";
import { TagsInput } from "@/components/parties/tags-input";
import { useRouter } from "@/hooks/use-locale-navigation";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { ApiClientError, apiClient, describeApiError, isKeptRefusal } from "@/lib/api/client";
import { MAX_PAYMENT_TERMS_DAYS, NOTE_BODY_MAX } from "@/lib/parties/contact";
import type { SupplierDetail } from "@/lib/suppliers/supplier-types";

interface FormValues {
  name: string;
  code: string;
  contactName: string;
  phone: string;
  email: string;
  website: string;
  taxId: string;
  /** G17: a new bill from them starts as reverse charge. */
  reverseCharge: boolean;
  /** G16: the withholding rate a payment to them starts with ("" none). */
  withholdingRateId: string;
  paymentTermsDays: number;
  tags: string[];
  address: AddressValue;
  note: string;
}

/** The withholding picker's "none" (an item value cannot be empty). */
const NO_WITHHOLDING = "__none__";

function valuesOf(supplier: SupplierDetail | null): FormValues {
  return {
    name: supplier?.name ?? "",
    code: supplier?.code ?? "",
    contactName: supplier?.contactName ?? "",
    phone: supplier?.phone ?? "",
    email: supplier?.email ?? "",
    website: supplier?.website ?? "",
    taxId: supplier?.taxId ?? "",
    reverseCharge: supplier?.reverseCharge === true,
    withholdingRateId: supplier?.withholdingRateId ?? "",
    paymentTermsDays: supplier?.paymentTermsDays ?? 0,
    tags: supplier?.tags ?? [],
    address: addressValueOf(supplier?.address),
    note: "",
  };
}

/** The fields as the routes take them (no note). */
function bodyOf(values: FormValues) {
  return {
    name: values.name.trim(),
    code: values.code.trim(),
    contactName: values.contactName.trim(),
    phone: values.phone.trim(),
    email: values.email.trim(),
    website: values.website.trim(),
    taxId: values.taxId.trim(),
    reverseCharge: values.reverseCharge,
    withholdingRateId: values.withholdingRateId || null,
    paymentTermsDays: values.paymentTermsDays,
    tags: values.tags,
    address: addressBody(values.address),
  };
}

/** Only what the editor changed: a field they did not touch is never written back. */
function changesOf(original: FormValues, current: FormValues): Partial<ReturnType<typeof bodyOf>> {
  const before = bodyOf(original);
  const after = bodyOf(current);
  const changes: Record<string, unknown> = {};
  for (const key of Object.keys(after) as Array<keyof typeof after>) {
    if (JSON.stringify(after[key]) !== JSON.stringify(before[key])) changes[key] = after[key];
  }
  return changes;
}

/**
 * A supplier's details: who they are, who to talk to there, how long the
 * business has to pay their bills, their address and tax number (printed on
 * purchase orders). Adds a supplier, or edits one on their page.
 *
 * An edit sends what changed with the `updatedAt` it was read at: when someone
 * saved the supplier in between, the server refuses it and the form offers to
 * reload rather than putting their fields back.
 */
export function SupplierForm({
  supplier,
  readOnly = false,
  onSaved,
  onReload,
}: {
  supplier: SupplierDetail | null;
  readOnly?: boolean;
  onSaved?: (supplier: SupplierDetail) => void;
  /** Reads the supplier again (after someone else's save). */
  onReload?: () => Promise<void>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const router = useRouter();
  const [original] = useState<FormValues>(() => valuesOf(supplier));
  const [values, setValues] = useState<FormValues>(() => valuesOf(supplier));
  const [saving, setSaving] = useState(false);
  const [changedMeanwhile, setChangedMeanwhile] = useState(false);
  // One key per supplier being added: a retry after a lost answer is answered
  // with the supplier the first try made, never a second one.
  const [requestKey, setRequestKey] = useState(() => `supplier-${crypto.randomUUID()}`);
  const isNew = supplier === null;

  const set = <K extends keyof FormValues>(key: K, value: FormValues[K]) => setValues((current) => ({ ...current, [key]: value }));

  // G16: the withholding rates (Settings → Tax); none set up, the picker is not shown.
  const [withholdingRates, setWithholdingRates] = useState<Array<{ _id: string; name: string; rate: number; isActive: boolean }>>([]);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const data = await apiClient.get<{ rates: Array<{ _id: string; name: string; rate: number; isActive: boolean }> }>("/api/tax/withholding-rates");
        if (live) setWithholdingRates(data.rates);
      } catch {
        // No withholding rates to offer: the picker stays hidden.
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (readOnly || !values.name.trim()) return;
    setSaving(true);
    try {
      if (isNew) {
        const body = { ...bodyOf(values), ...(values.note.trim() ? { note: values.note.trim() } : {}) };
        const { supplier: created } = await apiClient.post<{ supplier: SupplierDetail }>("/api/suppliers", body, {
          headers: { "Idempotency-Key": requestKey },
        });
        toast.success(tSafe("suppliers.form.created", "{name} was added", { name: created.name }));
        router.push(`/suppliers/${created.id}`);
      } else {
        const body = { ...changesOf(original, values), expectedUpdatedAt: supplier.updatedAt };
        const { supplier: updated } = await apiClient.patch<{ supplier: SupplierDetail }>(`/api/suppliers/${supplier.id}`, body);
        setValues(valuesOf(updated));
        toast.success(tSafe("suppliers.form.saved", "Changes saved"));
        onSaved?.(updated);
      }
    } catch (error) {
      // A refusal the server keeps for its key: the corrected form is sent as a new request.
      if (isNew && isKeptRefusal(error)) setRequestKey(`supplier-${crypto.randomUUID()}`);
      if (error instanceof ApiClientError && error.code === "SUPPLIER_CHANGED") {
        setChangedMeanwhile(true);
        return;
      }
      toast.error(describeApiError(error, tSafe("suppliers.form.saveFailed", "The supplier was not saved")));
    } finally {
      setSaving(false);
    }
  };

  const reload = async () => {
    try {
      await onReload?.();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("suppliers.loadFailed", "The supplier could not be loaded")));
    }
  };

  const disabled = readOnly || saving;

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-4" data-testid="supplier-form">
      <AdminFormStickyHeader title={isNew ? tSafe("suppliers.form.newTitle", "Add supplier") : undefined} />
      {changedMeanwhile ? (
        <div className="border-status-danger-line bg-status-danger-soft text-status-danger-ink text-small flex flex-wrap items-center gap-2 rounded-control border p-3" role="alert" data-testid="supplier-changed">
          <span>
            {tSafe(
              "suppliers.form.changedMeanwhile",
              "Someone else changed this supplier while you were editing. Reload to see their changes, then make yours again.",
            )}
          </span>
          {onReload ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => void reload()}>
              {tSafe("suppliers.form.reload", "Reload")}
            </Button>
          ) : null}
        </div>
      ) : null}
      <FormLayout
        side={
          <SettingsCard title={tSafe("suppliers.form.settings", "Settings")}>
            <ToggleRow
              title={tSafe("suppliers.fields.reverseCharge", "Reverse charge")}
              description={tSafe(
                "suppliers.form.reverseChargeHint",
                "Their bills carry no tax and you account for it yourself (services from abroad). New bills start this way; each bill can change it.",
              )}
              checked={values.reverseCharge}
              disabled={disabled}
              onCheckedChange={(checked) => set("reverseCharge", checked)}
            />
          </SettingsCard>
        }
        actionBar={
          readOnly ? null : (
            <FormActionBar
              mode={isNew ? "create" : "edit"}
              dirty={!isNew && Object.keys(changesOf(original, values)).length > 0}
              saving={saving}
              canSave={values.name.trim() !== ""}
              reason={tSafe("suppliers.form.nameToContinue", "Add a name to continue")}
              note={tSafe("admin.settings.saveBar.unsaved", "Unsaved changes")}
              saveLabel={isNew ? tSafe("suppliers.form.create", "Add supplier") : tSafe("common.save", "Save")}
              cancelLabel={isNew ? tSafe("common.cancel", "Cancel") : tSafe("admin.settings.saveBar.discard", "Discard")}
              onCancel={isNew ? () => router.push("/suppliers") : () => setValues(original)}
              saveTestId="supplier-save"
            />
          )
        }
      >
          <FormSection title={tSafe("suppliers.form.details", "Supplier")}>
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="supplier-name">{tSafe("suppliers.fields.name", "Name")}</Label>
                <Input id="supplier-name" value={values.name} maxLength={120} disabled={disabled} required onChange={(event) => set("name", event.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="supplier-code">{tSafe("suppliers.fields.code", "Code")}</Label>
                <Input id="supplier-code" value={values.code} maxLength={20} disabled={disabled} onChange={(event) => set("code", event.target.value.toUpperCase())} />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="supplier-contact">{tSafe("suppliers.fields.contactName", "Contact person")}</Label>
              <Input id="supplier-contact" value={values.contactName} maxLength={120} disabled={disabled} onChange={(event) => set("contactName", event.target.value)} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="supplier-phone">{tSafe("suppliers.fields.phone", "Phone")}</Label>
                <Input id="supplier-phone" type="tel" inputMode="tel" value={values.phone} maxLength={40} disabled={disabled} onChange={(event) => set("phone", event.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="supplier-email">{tSafe("suppliers.fields.email", "Email")}</Label>
                <Input id="supplier-email" type="email" value={values.email} maxLength={254} disabled={disabled} onChange={(event) => set("email", event.target.value)} />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="supplier-website">{tSafe("suppliers.fields.website", "Website")}</Label>
              <Input id="supplier-website" value={values.website} maxLength={300} disabled={disabled} onChange={(event) => set("website", event.target.value)} />
            </div>
          </FormSection>

          <FormSection title={tSafe("suppliers.form.terms", "Terms and tax")} description={tSafe("suppliers.form.termsHint", "A bill falls due this many days after its date; 0 means on receipt.")}>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="supplier-terms">{tSafe("suppliers.fields.paymentTermsDays", "Payment terms (days)")}</Label>
                <NumberInput
                  id="supplier-terms"
                  value={values.paymentTermsDays}
                  min={0}
                  max={MAX_PAYMENT_TERMS_DAYS}
                  whenEmpty={0}
                  normalize={(value) => Math.round(value)}
                  disabled={disabled}
                  onValueChange={(days) => set("paymentTermsDays", days ?? 0)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="supplier-tax-id">{tSafe("suppliers.fields.taxId", "Tax ID")}</Label>
                <Input id="supplier-tax-id" value={values.taxId} maxLength={50} disabled={disabled} onChange={(event) => set("taxId", event.target.value)} />
              </div>
            </div>
            {/* G16/G17 (2026-10-26 tax review): both optional; off and none are how bills and payments always worked. */}
            <div className="grid gap-4 sm:grid-cols-2">
              {withholdingRates.length > 0 || values.withholdingRateId ? (
                <div className="space-y-2">
                  <Label htmlFor="supplier-withholding">{tSafe("suppliers.fields.withholdingRate", "Withholding tax on payments")}</Label>
                  <Select
                    value={values.withholdingRateId || NO_WITHHOLDING}
                    disabled={disabled}
                    onValueChange={(value) => set("withholdingRateId", value === NO_WITHHOLDING ? "" : value)}
                  >
                    <SelectTrigger id="supplier-withholding" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_WITHHOLDING}>{tSafe("suppliers.form.noWithholding", "None")}</SelectItem>
                      {withholdingRates
                        .filter((rate) => rate.isActive || rate._id === values.withholdingRateId)
                        .map((rate) => (
                          <SelectItem key={rate._id} value={rate._id}>
                            {`${rate.name} · ${rate.rate}%`}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                  <p className="text-muted-foreground text-xs">
                    {tSafe("suppliers.form.withholdingHint", "A payment to them starts with this rate held back for the tax office; each payment can change it.")}
                  </p>
                </div>
              ) : null}
            </div>
            <div className="space-y-2">
              <Label htmlFor="supplier-tags">{tSafe("suppliers.fields.tags", "Tags")}</Label>
              <TagsInput
                id="supplier-tags"
                value={values.tags}
                disabled={disabled}
                onChange={(tags) => set("tags", tags)}
                placeholder={tSafe("customers.form.tagsPlaceholder", "Type a tag and press comma")}
                removeLabel={(tag) => tSafe("customers.form.removeTag", "Remove {tag}", { tag })}
              />
            </div>
          </FormSection>

          <FormSection title={tSafe("customers.form.address", "Address")}>
            <AddressFields idPrefix="supplier-address" value={values.address} disabled={disabled} onChange={(address) => set("address", address)} />
          </FormSection>

        {isNew ? (
              <FormSection title={tSafe("customers.form.firstNote", "A first note")} description={tSafe("customers.form.firstNoteHint", "Signed with your name. Notes are never edited or deleted.")}>
                <Textarea value={values.note} rows={3} maxLength={NOTE_BODY_MAX} disabled={disabled} onChange={(event) => set("note", event.target.value)} />
              </FormSection>
        ) : null}
      </FormLayout>
    </form>
  );
}

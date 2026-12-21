"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { formatCalendarDay } from "@/lib/dates/calendar-day";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { specBodyOf, specDraftOf, type DeviceModel, type ProductModel, type SpecDraft, type SpecField, type SpecValue } from "@/lib/electronics/models-view";

/**
 * BT T2 Electronics (D-770): a product's Model and specification card on its page. The model it is sold as (Settings →
 * Inventory "Models"; the models it fits as an accessory are named) and its value for each of the shop's specification
 * fields ("Specifications"), checked as the server checks them, saved whole. Each half shows only while its switch is on.
 */
export function ModelSpecCard({
  productId,
  model,
  spec,
  canEdit,
  template = null,
}: {
  productId: string;
  model: ProductModel | null;
  spec: { fields: SpecField[]; values: Record<string, SpecValue> } | null;
  canEdit: boolean;
  /** BT HP2 (D-750): the shop type's template, offered while the shop holds no field. */
  template?: "hardware" | "auto_parts" | null;
}) {
  const t = useTranslations("electronics.card");
  return (
    <Card data-model-spec-card="">
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {model ? <ModelPart productId={productId} initial={model} canEdit={canEdit} /> : null}
        {spec ? <SpecPart productId={productId} fields={spec.fields} initial={spec.values} canEdit={canEdit} template={template} /> : null}
      </CardContent>
    </Card>
  );
}

function ModelPart({ productId, initial, canEdit }: { productId: string; initial: ProductModel; canEdit: boolean }) {
  const t = useTranslations("electronics.card");
  const locale = useLocale();
  const [models, setModels] = useState<DeviceModel[]>([]);
  const [modelId, setModelId] = useState(initial.model?.id ?? "");
  const [saved, setSaved] = useState(initial);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!canEdit) return;
    native(api.GET("/api/v1/device-models", { params: { query: { status: "active" } } }))
      .then((answer) => setModels(answer.models as DeviceModel[]))
      .catch(() => setModels([]));
  }, [canEdit]);

  async function save() {
    setBusy(true);
    try {
      const answer = (await native(api.PUT("/api/v1/device-models/products/{productId}", { params: { path: { productId } }, body: { modelId: modelId || null } }))) as ProductModel;
      setSaved(answer);
      toast.success(t("modelSaved"));
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-2" data-model-part="">
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-xs">
          <span className="text-muted-foreground">{t("model")}</span>
          {canEdit ? (
            <NativeSelect aria-label={t("model")} value={modelId} onChange={(event) => setModelId(event.target.value)}>
              <option value="">{t("noModel")}</option>
              {saved.model && !models.some((each) => each.id === saved.model!.id) ? <option value={saved.model.id}>{saved.model.name}</option> : null}
              {models.map((each) => (
                <option key={each.id} value={each.id}>
                  {[each.brand?.name, each.name, each.code ? `(${each.code})` : ""].filter(Boolean).join(" ")}
                </option>
              ))}
            </NativeSelect>
          ) : (
            <span className="block text-small">{saved.model?.name ?? t("noModel")}</span>
          )}
        </label>
        {canEdit && modelId !== (saved.model?.id ?? "") ? (
          <Button type="button" size="sm" disabled={busy} onClick={() => void save()} data-save-product-model="">
            {t("save")}
          </Button>
        ) : null}
      </div>
      {saved.model?.releasedOn ? <p className="text-xs text-ink-3">{t("released", { day: formatCalendarDay(saved.model.releasedOn, locale) })}</p> : null}
      {saved.fits.length ? <p className="text-xs text-ink-3" data-fits="">{t("fits", { models: saved.fits.map((each) => each.name).join(", ") })}</p> : null}
    </section>
  );
}

function SpecPart({ productId, fields, initial, canEdit, template = null }: { productId: string; fields: SpecField[]; initial: Record<string, SpecValue>; canEdit: boolean; template?: "hardware" | "auto_parts" | null }) {
  const t = useTranslations("electronics.card");
  const [draft, setDraft] = useState<SpecDraft>(() => specDraftOf(fields, initial));
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  if (fields.length === 0)
    return (
      <div className="space-y-2">
        <p className="text-small text-ink-3">{t("noFields")}</p>
        {null}
      </div>
    );

  async function save() {
    const { values, errors: problems } = specBodyOf(fields, draft);
    setErrors(problems);
    if (Object.keys(problems).length) return;
    setBusy(true);
    try {
      const answer = await native(api.PUT("/api/v1/specifications/products/{productId}", { params: { path: { productId } }, body: { values } }));
      setDraft(specDraftOf(fields, answer.values as Record<string, SpecValue>));
      toast.success(t("specSaved"));
    } catch (error) {
      const found = (error as { errors?: Record<string, string[]> }).errors;
      if (found) setErrors(found);
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3" data-spec-part="">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {fields.map((field) => {
          const label = field.unit ? `${field.label} (${field.unit})` : field.label;
          const value = draft[field.key] ?? "";
          const set = (next: string) => setDraft({ ...draft, [field.key]: next });
          return (
            <label key={field.key} className="space-y-1 text-xs" data-spec-field={field.key}>
              <span className="text-muted-foreground">{label}</span>
              {field.kind === "choice" || field.kind === "yes_no" ? (
                <NativeSelect aria-label={field.label} value={value} disabled={!canEdit} onChange={(event) => set(event.target.value)}>
                  <option value="">{t("notSaid")}</option>
                  {field.kind === "yes_no" ? (
                    <>
                      <option value="yes">{t("yes")}</option>
                      <option value="no">{t("no")}</option>
                    </>
                  ) : (
                    field.choices.map((choice) => (
                      <option key={choice} value={choice}>
                        {choice}
                      </option>
                    ))
                  )}
                </NativeSelect>
              ) : (
                <Input aria-label={field.label} value={value} disabled={!canEdit} inputMode={field.kind === "number" ? "decimal" : undefined} maxLength={200} onChange={(event) => set(event.target.value)} />
              )}
              {errors[field.key] ? <span className="text-destructive">{errors[field.key]![0]}</span> : null}
            </label>
          );
        })}
      </div>
      {canEdit ? (
        <Button type="button" size="sm" disabled={busy} onClick={() => void save()} data-save-spec="">
          {t("saveSpec")}
        </Button>
      ) : null}
    </section>
  );
}

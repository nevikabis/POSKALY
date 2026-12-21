"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { STYLE_FITS, STYLE_GENDERS, STYLE_NECKLINES, STYLE_SLEEVES } from "@/lib/contracts/fashion";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import type { StyleAttributes } from "@/lib/fashion/fashion-view";

type Draft = { fabric: string; fit: string; neckline: string; sleeve: string; gender: string; ageFrom: string; ageTo: string };

const draftOf = (style: StyleAttributes): Draft => ({
  fabric: style.fabric ?? "",
  fit: style.fit ?? "",
  neckline: style.neckline ?? "",
  sleeve: style.sleeve ?? "",
  gender: style.gender ?? "",
  ageFrom: style.ageFrom === null ? "" : String(style.ageFrom),
  ageTo: style.ageTo === null ? "" : String(style.ageTo),
});

/** What the save sends: blanks as not said, ages as whole numbers. */
export function styleBodyOf(draft: Draft) {
  const age = (value: string) => (value.trim() === "" ? null : Number(value));
  return {
    fabric: draft.fabric.trim() || null,
    fit: (draft.fit || null) as StyleAttributes["fit"],
    neckline: (draft.neckline || null) as StyleAttributes["neckline"],
    sleeve: (draft.sleeve || null) as StyleAttributes["sleeve"],
    gender: (draft.gender || null) as StyleAttributes["gender"],
    ageFrom: age(draft.ageFrom),
    ageTo: age(draft.ageTo),
  };
}

/**
 * BT T3 Fashion (D-767): a stock item's Style card on its product page, a fashion shop's alone (`fashion.sizing`): its fabric,
 * fit, neckline, sleeve, who it is for and the ages it fits, without a variant (SKU) for any of them. Saved on its own
 * (`PUT /fashion/styles/:id/attributes`); the product list and the till find the style by its fabric or these words, and
 * Reports → Sales by attribute groups by them.
 */
export function StyleAttributesCard({ productId, initial, canEdit }: { productId: string; initial: StyleAttributes; canEdit: boolean }) {
  const t = useTranslations("fashion.style");
  const [draft, setDraft] = useState<Draft>(() => draftOf(initial));
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });

  async function save() {
    setBusy(true);
    setErrors({});
    try {
      const saved = await native(api.PUT("/api/v1/fashion/styles/{id}/attributes", { params: { path: { id: productId } }, body: styleBodyOf(draft) }));
      setDraft(draftOf(saved));
      toast.success(t("saved"));
    } catch (error) {
      const fields = (error as { errors?: Record<string, string[]> }).errors;
      if (fields) setErrors(fields);
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  const select = (field: "fit" | "neckline" | "sleeve" | "gender", values: readonly string[]) => (
    <label className="space-y-1 text-xs">
      <span className="text-muted-foreground">{t(`fields.${field}`)}</span>
      <select
        aria-label={t(`fields.${field}`)}
        className="h-9 w-full rounded-md border border-line bg-background px-2 text-sm"
        value={draft[field]}
        disabled={!canEdit || busy}
        onChange={(event) => set({ [field]: event.target.value })}
      >
        <option value="">{t("notSaid")}</option>
        {values.map((value) => (
          <option key={value} value={value}>
            {t(`${field}.${value}`)}
          </option>
        ))}
      </select>
      {errors[field] ? <span className="text-destructive">{errors[field]![0]}</span> : null}
    </label>
  );

  return (
    <Card data-style-card="">
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-xs sm:col-span-2">
            <span className="text-muted-foreground">{t("fields.fabric")}</span>
            <Input aria-label={t("fields.fabric")} value={draft.fabric} maxLength={80} placeholder={t("fabricPlaceholder")} disabled={!canEdit || busy} onChange={(event) => set({ fabric: event.target.value })} />
            {errors.fabric ? <span className="text-destructive">{errors.fabric[0]}</span> : null}
          </label>
          {select("fit", STYLE_FITS)}
          {select("neckline", STYLE_NECKLINES)}
          {select("sleeve", STYLE_SLEEVES)}
          {select("gender", STYLE_GENDERS)}
          <label className="space-y-1 text-xs">
            <span className="text-muted-foreground">{t("fields.ageFrom")}</span>
            <Input aria-label={t("fields.ageFrom")} inputMode="numeric" value={draft.ageFrom} disabled={!canEdit || busy} onChange={(event) => set({ ageFrom: event.target.value })} />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-muted-foreground">{t("fields.ageTo")}</span>
            <Input aria-label={t("fields.ageTo")} inputMode="numeric" value={draft.ageTo} disabled={!canEdit || busy} onChange={(event) => set({ ageTo: event.target.value })} />
            {errors.ageTo || errors.ageFrom ? <span className="text-destructive">{(errors.ageTo ?? errors.ageFrom)![0]}</span> : null}
          </label>
        </div>
        {canEdit ? (
          <Button type="button" disabled={busy} onClick={() => void save()} data-save-style="">
            {t("save")}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}

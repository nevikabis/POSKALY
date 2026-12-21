"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Switch } from "@/components/ui/switch";
import type { Settings } from "@/components/settings/types";
import { Segmented } from "@/components/settings/fields/segmented";
import { SettingList, SettingRow } from "@/components/settings/fields/setting-row";
import { calculateGtinCheckDigit } from "@/lib/barcode/standards";
import { parseScaleBarcode } from "@/lib/barcode/scale-barcode";
import {
  DEFAULT_POS_SETTINGS,
  SCALE_BARCODE_BOUNDS,
  type ScaleBarcodeMode,
  type ScaleBarcodeSettings,
} from "@/lib/settings/sections/pos";

const cautionClass = "text-amber-700 dark:text-amber-400";

/** The example label's item code and values: 1.250 kg, or 12.50. */
const EXAMPLE_ITEM = "1234";
const EXAMPLE_VALUE: Record<ScaleBarcodeMode, number> = { weight: 1.25, price: 12.5 };

/** The label this layout prints for the example item, with its check digit; null when the layout is not 12 or 13 digits. */
function exampleLabel(scale: ScaleBarcodeSettings): string | null {
  const prefix = scale.prefixes[0] ?? "";
  const length = prefix.length + scale.itemDigits + scale.valueDigits + 1;
  if (!prefix || !(SCALE_BARCODE_BOUNDS.lengths as readonly number[]).includes(length)) return null;
  const item = EXAMPLE_ITEM.padStart(scale.itemDigits, "0").slice(-scale.itemDigits);
  const value = String(Math.round(EXAMPLE_VALUE[scale.mode] * 10 ** scale.decimals)).padStart(scale.valueDigits, "0").slice(-scale.valueDigits);
  const payload = `${prefix}${item}${value}`;
  return `${payload}${calculateGtinCheckDigit(payload)}`;
}

/**
 * CRM 2 P43 (X1-F): Settings → POS → Scale barcodes. The switch and the
 * layout the business's scale prints its labels in; the example shows what
 * the till will read (lib/barcode/scale-barcode.ts). The layout is edited as
 * stored, so a part being changed is never snapped back; the save checks
 * that it adds up to 12 or 13 digits.
 */
export function PosScaleBarcodesCard({ settings, updateField }: { settings: Settings; updateField: (path: string, value: unknown) => void }) {
  const t = useTranslations("admin.settings.pos.scaleBarcodes");
  const scale: ScaleBarcodeSettings = { ...DEFAULT_POS_SETTINGS.scaleBarcodes, ...settings.pos?.scaleBarcodes };
  const update = (patch: Partial<ScaleBarcodeSettings>) => updateField("pos.scaleBarcodes", { ...scale, ...patch });
  const modeOptions: readonly { id: ScaleBarcodeMode; label: string }[] = [
    { id: "weight", label: t("modeWeight") },
    { id: "price", label: t("modePrice") },
  ];
  const label = exampleLabel(scale);
  const reading = label ? parseScaleBarcode(label, { ...scale, enabled: true }) : null;
  const total = (scale.prefixes[0]?.length ?? 0) + scale.itemDigits + scale.valueDigits + 1;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
        <CardAction>
          <Switch checked={scale.enabled} aria-label={t("title")} onCheckedChange={(on) => update({ enabled: on })} />
        </CardAction>
      </CardHeader>
      {scale.enabled ? (
        <CardContent className="space-y-3">
          <SettingList>
            <SettingRow inputId="posScalePrefixes" label={t("prefixes")} hint={t("prefixesHint")}>
              <PrefixesField key={scale.prefixes.join(",")} value={scale.prefixes} onChange={(prefixes) => update({ prefixes })} />
            </SettingRow>
            <SettingRow inputId="posScaleItemDigits" label={t("itemDigits")} hint={t("itemDigitsHint")}>
              <NumberInput
                id="posScaleItemDigits"
                className="w-20 tabular-nums"
                min={SCALE_BARCODE_BOUNDS.itemDigits.min}
                max={SCALE_BARCODE_BOUNDS.itemDigits.max}
                step={1}
                value={scale.itemDigits}
                whenEmpty="keep"
                normalize={Math.trunc}
                onValueChange={(next) => {
                  if (next !== undefined) update({ itemDigits: next });
                }}
              />
            </SettingRow>
            <SettingRow inputId="posScaleMode" label={t("mode")} hint={t("modeHint")}>
              <span id="posScaleModeLabel" className="sr-only">
                {t("mode")}
              </span>
              <Segmented
                labelledBy="posScaleModeLabel"
                className="w-full grid-cols-2"
                value={scale.mode}
                options={modeOptions}
                // A weight is read to the gram, a price to the cent, unless the scale says otherwise.
                onChange={(mode) => update({ mode, decimals: mode === "weight" ? 3 : 2 })}
              />
            </SettingRow>
            <SettingRow inputId="posScaleValueDigits" label={t("valueDigits")} hint={t("valueDigitsHint")}>
              <NumberInput
                id="posScaleValueDigits"
                className="w-20 tabular-nums"
                min={SCALE_BARCODE_BOUNDS.valueDigits.min}
                max={SCALE_BARCODE_BOUNDS.valueDigits.max}
                step={1}
                value={scale.valueDigits}
                whenEmpty="keep"
                normalize={Math.trunc}
                onValueChange={(next) => {
                  if (next !== undefined) update({ valueDigits: next });
                }}
              />
            </SettingRow>
            <SettingRow inputId="posScaleDecimals" label={t("decimals")} hint={t("decimalsHint")}>
              <NumberInput
                id="posScaleDecimals"
                className="w-20 tabular-nums"
                min={SCALE_BARCODE_BOUNDS.decimals.min}
                max={SCALE_BARCODE_BOUNDS.decimals.max}
                step={1}
                value={scale.decimals}
                whenEmpty="keep"
                normalize={Math.trunc}
                onValueChange={(next) => {
                  if (next !== undefined) update({ decimals: next });
                }}
              />
            </SettingRow>
          </SettingList>
          {label && reading?.status === "read" ? (
            <p className="text-muted-foreground text-sm">
              {t("example", {
                code: label,
                item: reading.itemCode,
                value: reading.value.toFixed(scale.decimals),
                mode: scale.mode,
              })}
            </p>
          ) : (
            <p className={`text-sm ${cautionClass}`}>{t("lengthProblem", { count: total })}</p>
          )}
          <p className="text-muted-foreground text-xs">{t("productHint")}</p>
        </CardContent>
      ) : null}
    </Card>
  );
}

/** The prefixes, typed as a comma-separated list and kept when the field is left; an empty list keeps the old one. */
function PrefixesField({ value, onChange }: { value: string[]; onChange: (next: string[]) => void }) {
  const [text, setText] = useState(value.join(", "));
  return (
    <Input
      id="posScalePrefixes"
      className="w-full tabular-nums"
      inputMode="numeric"
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        const next = [...new Set(text.split(/[,\s]+/).filter(Boolean))];
        if (next.length === 0) {
          setText(value.join(", "));
          return;
        }
        if (next.join(",") !== value.join(",")) onChange(next);
        else setText(next.join(", "));
      }}
    />
  );
}

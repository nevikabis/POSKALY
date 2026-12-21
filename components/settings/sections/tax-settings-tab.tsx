"use client";

import { useLocale, useTranslations } from "next-intl";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SettingBlock, SettingList, SettingRow, SettingSwitchItem } from "@/components/settings/fields/setting-row";
import type { Settings } from "@/components/settings/types";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { SettingsTabHeader } from "./settings-tab-header";
import { StickySaveFooter } from "./sticky-save-footer";
import { ExemptReasonsField } from "./tax/exempt-reasons-field";
import { TaxBranchOverridesCard, type TaxBranchSummary } from "./tax/tax-branch-overrides-card";
import { TaxGroupsCard } from "./tax/tax-groups-card";
import { TaxRatesCard } from "./tax/tax-rates-card";
import { formatPercent, type TaxGroupItem, type TaxRateItem } from "./tax/tax-types";
import { useTaxCatalog } from "./tax/use-tax-catalog";

/** The Select's stand-in for "no default group" (an item value cannot be empty). */
const NO_GROUP = "__none__";

/**
 * Settings → Tax: the business's tax defaults — whether prices include tax,
 * how tax is rounded, the default group, the exemption reasons — saved with
 * the save bar like every settings page; and the tax rates and groups, which
 * save on their own the moment a dialog is saved.
 *
 * `general.pricesIncludeTax` lives in the General section and is shown here
 * too; only an account holding `settings.general` may change it.
 */
export function TaxSettingsTab(props: {
  settings: Settings;
  isSaving: boolean;
  isDirty: boolean;
  /** Whether the viewer may change `general.pricesIncludeTax`. */
  canEditGeneral: boolean;
  /** The saved default group, badged in the groups list. */
  savedDefaultGroupId: string | null;
  initialRates: TaxRateItem[] | null;
  initialGroups: TaxGroupItem[] | null;
  /** G14: the branches for their tax overrides; null loads them. */
  initialBranches?: TaxBranchSummary[] | null;
  updateNestedField: (path: string, value: unknown) => void;
  onSave: () => void | Promise<unknown>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { rates, groups, loading, refresh } = useTaxCatalog(props.initialRates, props.initialGroups);

  const tax: NonNullable<Settings["tax"]> = props.settings.tax ?? {};
  const rounding = tax.rounding === "line" ? "line" : "document";
  const defaultGroupId = tax.defaultTaxGroupId || null;
  const exemptReasons = Array.isArray(tax.exemptReasons) ? tax.exemptReasons : [];
  const pricesIncludeTax = Boolean(props.settings.general?.pricesIncludeTax);
  const exemptPermission = tax.exemptPermission === "own" ? "own" : "discount";

  // Offered: the active groups, plus the current default even when switched off.
  const groupChoices = groups.filter((group) => group.isActive || group._id === defaultGroupId);
  const defaultMissing = Boolean(defaultGroupId) && !loading && !groups.some((group) => group._id === defaultGroupId);

  const roundingOptions = [
    {
      id: "document" as const,
      label: tSafe("settings.tax.roundingDocument", "Per document (recommended)"),
      hint: tSafe(
        "settings.tax.roundingDocumentHint",
        "Each line's tax is worked out exactly and the sale's total tax is rounded once, then shared back over the lines.",
      ),
    },
    {
      id: "line" as const,
      label: tSafe("settings.tax.roundingLine", "Per line"),
      hint: tSafe(
        "settings.tax.roundingLineHint",
        "Each line's tax is rounded on its own and the lines are added up, as some tax authorities require.",
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <SettingsTabHeader
        title={tSafe("settings.tax.title", "Tax")}
        description={tSafe(
          "settings.tax.description",
          "The rates you charge, how they combine into tax groups, and the defaults every sale and purchase starts from.",
        )}
      />

      {/* The save bar's form: it rides the viewport while this card is on screen. */}
      <div className="space-y-4">
        {/* G1: the business's own tax registration, printed on its receipts and invoices. */}
        <Card>
          <CardHeader>
            <CardTitle>{tSafe("settings.tax.registrationTitle", "Your tax registration")}</CardTitle>
            <CardDescription>
              {tSafe(
                "settings.tax.registrationDescription",
                "Optional. The number the tax office gave the business (VAT, GST, BIN, ABN, TRN). Receipts print it when Settings → Receipt → “Show tax numbers” is on; invoice templates print it where they show it. A branch can have its own in Settings → Branches.",
              )}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid gap-4 @xl:grid-cols-[14rem_minmax(0,1fr)]">
              <div className="space-y-1.5">
                <label htmlFor="tax-registration-label" className="text-sm font-medium">
                  {tSafe("settings.tax.registrationLabel", "What it is called")}
                </label>
                <Input
                  id="tax-registration-label"
                  value={tax.registrationLabel ?? ""}
                  maxLength={40}
                  placeholder={tSafe("settings.tax.registrationLabelPlaceholder", "e.g. VAT No., GSTIN")}
                  onChange={(event) => props.updateNestedField("tax.registrationLabel", event.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="tax-registration-number" className="text-sm font-medium">
                  {tSafe("settings.tax.registrationNumber", "Tax registration number")}
                </label>
                <Input
                  id="tax-registration-number"
                  value={tax.registrationNumber ?? ""}
                  maxLength={50}
                  placeholder={tSafe("settings.tax.optional", "Optional")}
                  onChange={(event) => props.updateNestedField("tax.registrationNumber", event.target.value)}
                />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{tSafe("settings.tax.defaultsTitle", "Tax defaults")}</CardTitle>
            <CardDescription>
              {tSafe("settings.tax.defaultsDescription", "How tax is worked out unless a product or category says otherwise.")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <SettingList>
              <SettingSwitchItem
                title={tSafe("admin.settings.general.pricesIncludeTax", "Prices include tax")}
                description={
                  <>
                    {tSafe(
                      "admin.settings.general.pricesIncludeTaxHint",
                      "On: the price you type on a product is what the customer pays, and the tax is taken out of it. Off: tax is added at the POS.",
                    )}
                    {props.canEditGeneral ? null : (
                      <span className="mt-1 block text-xs text-amber-600 dark:text-amber-400">
                        {tSafe(
                          "settings.tax.pricesIncludeTaxLocked",
                          "Only someone who can change the General settings can change this.",
                        )}
                      </span>
                    )}
                  </>
                }
                checked={pricesIncludeTax}
                disabled={!props.canEditGeneral}
                onCheckedChange={(checked) => props.updateNestedField("general.pricesIncludeTax", checked)}
              />

              <SettingBlock
                label={tSafe("settings.tax.rounding", "Rounding")}
                hint={tSafe("settings.tax.roundingHint", "When the tax on a sale is rounded to what the currency can hold.")}
              >
                <RadioGroup
                  value={rounding}
                  onValueChange={(value) => props.updateNestedField("tax.rounding", value === "line" ? "line" : "document")}
                  className="grid gap-2 @xl:grid-cols-2"
                  aria-label={tSafe("settings.tax.rounding", "Rounding")}
                >
                  {roundingOptions.map((option) => {
                    const id = `tax-rounding-${option.id}`;
                    return (
                      <label
                        key={option.id}
                        htmlFor={id}
                        className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 transition-colors hover:bg-muted/50 has-[[data-state=checked]]:border-primary/30 has-[[data-state=checked]]:bg-primary/5"
                      >
                        <RadioGroupItem id={id} value={option.id} className="mt-0.5" />
                        <span className="min-w-0 space-y-0.5">
                          <span className="block text-sm font-medium">{option.label}</span>
                          <span className="text-muted-foreground block text-xs">{option.hint}</span>
                        </span>
                      </label>
                    );
                  })}
                </RadioGroup>
                {pricesIncludeTax && rounding === "line" ? (
                  <p className="mt-2 text-xs text-amber-600 dark:text-amber-400">
                    {tSafe(
                      "settings.tax.roundingInclusiveNote",
                      "Prices include tax: sales are always rounded per document, so their totals add up. Per line applies when tax is added on top.",
                    )}
                  </p>
                ) : null}
              </SettingBlock>

              <SettingRow
                inputId="tax-default-group"
                label={tSafe("settings.tax.defaultGroup", "Default tax group")}
                hint={tSafe(
                  "settings.tax.defaultGroupHint",
                  "What a product is taxed at when neither it nor its category sets a group.",
                )}
                align="start"
              >
                <Select
                  value={defaultGroupId ?? NO_GROUP}
                  onValueChange={(value) =>
                    props.updateNestedField("tax.defaultTaxGroupId", value === NO_GROUP ? null : value)
                  }
                >
                  <SelectTrigger id="tax-default-group" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_GROUP}>
                      {tSafe("settings.tax.noDefaultGroup", "None — tax-free unless a product or category sets a group")}
                    </SelectItem>
                    {defaultMissing && defaultGroupId ? (
                      <SelectItem value={defaultGroupId}>
                        {tSafe("settings.tax.missingGroup", "A group that no longer exists")}
                      </SelectItem>
                    ) : null}
                    {groupChoices.map((group) => (
                      <SelectItem key={group._id} value={group._id}>
                        {`${group.name} · ${formatPercent(group.effectiveRate, locale)}`}
                        {group.isActive ? "" : ` (${tSafe("settings.tax.inactive", "Inactive")})`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </SettingRow>

              <SettingBlock
                inputId="tax-exempt-reason-new"
                label={tSafe("settings.tax.exemptReasons", "Tax exemption reasons")}
                hint={tSafe(
                  "settings.tax.exemptReasonsHint",
                  "The reasons a cashier picks from when selling tax-free. Keep each one short.",
                )}
              >
                <ExemptReasonsField
                  id="tax-exempt-reason-new"
                  value={exemptReasons}
                  onChange={(next) => props.updateNestedField("tax.exemptReasons", next)}
                />
              </SettingBlock>

              {/* G6: both optional; the defaults are how tax-free sales always worked. */}
              <SettingSwitchItem
                title={tSafe("settings.tax.exemptReasonsOnly", "Only the listed reasons")}
                description={tSafe(
                  "settings.tax.exemptReasonsOnlyHint",
                  "On: a cashier picks one of the reasons above, never types their own. Off: they may type one.",
                )}
                checked={tax.exemptReasonsOnly === true}
                disabled={exemptReasons.length === 0}
                onCheckedChange={(checked) => props.updateNestedField("tax.exemptReasonsOnly", checked)}
              />

              <SettingBlock
                label={tSafe("settings.tax.exemptPermission", "Who may sell tax-free")}
                hint={tSafe("settings.tax.exemptPermissionHint", "A tax-exempt customer's sales are tax-free for everyone; this is for a cashier selling tax-free on request.")}
              >
                <RadioGroup
                  value={exemptPermission}
                  onValueChange={(value) => props.updateNestedField("tax.exemptPermission", value === "own" ? "own" : "discount")}
                  className="grid gap-2 @xl:grid-cols-2"
                  aria-label={tSafe("settings.tax.exemptPermission", "Who may sell tax-free")}
                >
                  {[
                    {
                      id: "discount" as const,
                      label: tSafe("settings.tax.exemptPermissionDiscount", "Whoever may give discounts"),
                      hint: tSafe("settings.tax.exemptPermissionDiscountHint", "The \"Give discounts\" permission. As it has always been."),
                    },
                    {
                      id: "own" as const,
                      label: tSafe("settings.tax.exemptPermissionOwn", "Only those allowed to sell tax-free"),
                      hint: tSafe("settings.tax.exemptPermissionOwnHint", "The \"Sell tax-free\" permission, given in Staff → Roles."),
                    },
                  ].map((option) => {
                    const id = `tax-exempt-permission-${option.id}`;
                    return (
                      <label
                        key={option.id}
                        htmlFor={id}
                        className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 transition-colors hover:bg-muted/50 has-[[data-state=checked]]:border-primary/30 has-[[data-state=checked]]:bg-primary/5"
                      >
                        <RadioGroupItem id={id} value={option.id} className="mt-0.5" />
                        <span className="min-w-0 space-y-0.5">
                          <span className="block text-sm font-medium">{option.label}</span>
                          <span className="text-muted-foreground block text-xs">{option.hint}</span>
                        </span>
                      </label>
                    );
                  })}
                </RadioGroup>
              </SettingBlock>
            </SettingList>
          </CardContent>
        </Card>

        <StickySaveFooter
          label={tSafe("settings.tax.save", "Save tax settings")}
          isSaving={props.isSaving}
          isDirty={props.isDirty}
          onSave={props.onSave}
        />
      </div>

      <TaxRatesCard rates={rates} loading={loading} onChanged={refresh} />

      <TaxGroupsCard
        groups={groups}
        rates={rates}
        loading={loading}
        defaultGroupId={props.savedDefaultGroupId}
        onChanged={refresh}
      />

      <TaxBranchOverridesCard groups={groups} initialBranches={props.initialBranches ?? null} />
    </div>
  );
}

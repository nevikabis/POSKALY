"use client";

import { useTranslations } from "next-intl";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import type { Settings } from "@/components/settings/types";
import { ImageUploadField } from "@/components/settings/fields/image-upload-field";
import { Segmented } from "@/components/settings/fields/segmented";
import { SettingBlock, SettingList, SettingRow, SettingSwitchItem } from "@/components/settings/fields/setting-row";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { cn } from "@/lib/utils";
import {
  RECEIPT_TEXT_MAX,
  normalizeReceiptSettings,
  resolveReceiptTemplate,
  type ReceiptPaperWidth,
} from "@/lib/settings/sections/receipt";
import { SettingsTabHeader } from "./settings-tab-header";
import { StickySaveFooter } from "./sticky-save-footer";

/**
 * Settings → Receipt: the slip every till prints and emails. The preview is
 * drawn by the same `resolveReceiptTemplate` the till uses, so what is set
 * here is what comes out of the printer. A branch's own address, header and
 * footer (Settings → Branches) replace these for sales there.
 *
 * The table number's switch and its sample row are a restaurant's: with the
 * restaurant off (`restaurantOn`, read by the page) neither is shown, so a
 * retail business sees the tab as it was (docs/port-v1.1/PLAN.md A-30).
 */
export function ReceiptSettingsTab(props: {
  settings: Settings;
  restaurantOn: boolean;
  isSaving: boolean;
  isDirty: boolean;
  updateField: (path: string, value: unknown) => void;
  onSave: () => void | Promise<unknown>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { settings, updateField } = props;
  const receipt = normalizeReceiptSettings(settings.receipt);
  const preview = resolveReceiptTemplate(settings);

  const widths: readonly { id: `${ReceiptPaperWidth}`; label: string }[] = [
    { id: "58", label: tSafe("admin.settings.receipt.paper58", "58 mm") },
    { id: "80", label: tSafe("admin.settings.receipt.paper80", "80 mm") },
  ];

  return (
    <div className="space-y-4">
      <SettingsTabHeader
        title={tSafe("admin.settings.receipt.title", "Receipt")}
        description={tSafe(
          "admin.settings.receipt.description",
          "What every POS prints and sends. A branch's own address, header and footer replace these for sales there.",
        )}
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>{tSafe("admin.settings.receipt.layout", "Layout")}</CardTitle>
          </CardHeader>
          <CardContent>
            <SettingList>
              <SettingRow inputId="receiptPaper" label={tSafe("admin.settings.receipt.paper", "Paper width")}>
                <span id="receiptPaperLabel" className="sr-only">
                  {tSafe("admin.settings.receipt.paper", "Paper width")}
                </span>
                <Segmented
                  labelledBy="receiptPaperLabel"
                  className="w-full grid-cols-2"
                  value={`${receipt.paperWidth}`}
                  options={widths}
                  onChange={(value) => updateField("receipt.paperWidth", Number(value))}
                />
              </SettingRow>
              <SettingSwitchItem
                title={tSafe("admin.settings.receipt.showLogo", "Print the logo")}
                description={tSafe("admin.settings.receipt.showLogoDesc", "The business logo, or the one chosen below for receipts.")}
                checked={receipt.showLogo}
                onCheckedChange={(on) => updateField("receipt.showLogo", on)}
              />
              {receipt.showLogo ? (
                <SettingBlock
                  label={tSafe("admin.settings.receipt.logo", "Receipt logo")}
                  hint={tSafe("admin.settings.receipt.logoHint", "A black-and-white logo prints best. Empty uses the business logo.")}
                >
                  <ImageUploadField
                    id="receiptLogo"
                    label={tSafe("admin.settings.receipt.logo", "Receipt logo")}
                    value={receipt.logoUrl}
                    onChange={(url) => updateField("receipt.logoUrl", url)}
                  />
                </SettingBlock>
              ) : null}
              <SettingBlock inputId="receiptHeader" label={tSafe("admin.settings.receipt.header", "Header")}>
                <Textarea
                  id="receiptHeader"
                  rows={2}
                  maxLength={RECEIPT_TEXT_MAX}
                  value={receipt.header}
                  onChange={(event) => updateField("receipt.header", event.target.value)}
                  placeholder={tSafe("admin.settings.receipt.headerPlaceholder", "e.g. VAT reg. 123456789")}
                />
              </SettingBlock>
              <SettingBlock inputId="receiptFooter" label={tSafe("admin.settings.receipt.footer", "Footer")}>
                <Textarea
                  id="receiptFooter"
                  rows={2}
                  maxLength={RECEIPT_TEXT_MAX}
                  value={receipt.footer}
                  onChange={(event) => updateField("receipt.footer", event.target.value)}
                  placeholder={tSafe("admin.settings.receipt.footerPlaceholder", "e.g. Exchanges within 7 days with this receipt")}
                />
              </SettingBlock>
              <SettingSwitchItem
                title={tSafe("admin.settings.receipt.showTaxBreakdown", "Show the tax breakdown")}
                description={tSafe("admin.settings.receipt.showTaxBreakdownDesc", "One line per tax rate under the totals.")}
                checked={receipt.showTaxBreakdown}
                onCheckedChange={(on) => updateField("receipt.showTaxBreakdown", on)}
              />
              <SettingSwitchItem
                title={tSafe("admin.settings.receipt.showTaxByRate", "One line per tax rate")}
                description={tSafe(
                  "admin.settings.receipt.showTaxByRateDesc",
                  "Each tax on its own line (VAT 15%, SD 10%) in place of one Tax line. Off: one line, as before.",
                )}
                checked={receipt.showTaxByRate}
                onCheckedChange={(on) => updateField("receipt.showTaxByRate", on)}
              />
              <SettingSwitchItem
                title={tSafe("admin.settings.receipt.showTaxNumbers", "Show tax numbers")}
                description={tSafe(
                  "admin.settings.receipt.showTaxNumbersDesc",
                  "The business's tax number (Settings → Tax) under its details, and the customer's tax ID under their name, when they have them.",
                )}
                checked={receipt.showTaxNumbers}
                onCheckedChange={(on) => updateField("receipt.showTaxNumbers", on)}
              />
              <SettingSwitchItem
                title={tSafe("admin.settings.receipt.showLoyaltyBalance", "Show the loyalty balance")}
                description={tSafe("admin.settings.receipt.showLoyaltyBalanceDesc", "The customer's points after the sale, when loyalty is on.")}
                checked={receipt.showLoyaltyBalance}
                onCheckedChange={(on) => updateField("receipt.showLoyaltyBalance", on)}
              />
              {/* v1.1 (W5-T2): a restaurant sale made on a table names it with the order's details. */}
              {props.restaurantOn ? (
                <SettingSwitchItem
                  title={tSafe("admin.settings.receipt.showTableNumber", "Show the table number")}
                  description={tSafe(
                    "admin.settings.receipt.showTableNumberDesc",
                    "A restaurant sale made on a table prints the table (Table T4) with the order's details. A counter or takeaway sale prints nothing extra.",
                  )}
                  checked={receipt.showTableNumber}
                  onCheckedChange={(on) => updateField("receipt.showTableNumber", on)}
                />
              ) : null}
            </SettingList>
          </CardContent>
        </Card>

        <Card className="h-fit">
          <CardHeader>
            <CardTitle>{tSafe("admin.settings.receipt.preview", "Preview")}</CardTitle>
          </CardHeader>
          <CardContent className="flex justify-center">
            <div
              data-testid="receipt-preview"
              className={cn(
                "w-full space-y-2 rounded-sm border bg-white p-3 font-mono text-[11px] leading-snug text-black shadow-sm",
                preview.paperWidth === 58 ? "max-w-[13rem]" : "max-w-[18rem]",
              )}
            >
              <div className="space-y-0.5 text-center">
                {preview.logoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element -- a user's uploaded logo, any host.
                  <img src={preview.logoUrl} alt="" className="mx-auto mb-1 max-h-10 object-contain grayscale" />
                ) : null}
                <p className="text-xs font-bold">{preview.businessName}</p>
                {preview.address ? <p>{preview.address}</p> : null}
                {preview.phone ? <p>{preview.phone}</p> : null}
                {preview.showTaxNumbers && preview.taxNumber ? (
                  <p>{`${preview.taxNumberLabel || tSafe("pos.receipt.taxNumber", "Tax ID")}: ${preview.taxNumber}`}</p>
                ) : null}
                {preview.header ? <p className="whitespace-pre-line">{preview.header}</p> : null}
              </div>
              {/* v1.1 (W5-T2): a sample table, at a restaurant and only while the switch is on; 12 px on screen (the paper's size is unchanged). */}
              {props.restaurantOn && preview.showTableNumber ? (
                <div className="text-caption flex justify-between gap-2 border-t border-dashed border-black/40 pt-2" data-testid="receipt-preview-table">
                  <span className="shrink-0">{tSafe("pos.receipt.table", "Table")}</span>
                  <span className="min-w-0 text-end font-bold break-words">T4</span>
                </div>
              ) : null}
              <div className="border-t border-dashed border-black/40 pt-2">
                <div className="flex justify-between">
                  <span>{tSafe("admin.settings.receipt.sampleItem", "Sample item")} × 2</span>
                  <span>20.00</span>
                </div>
              </div>
              <div className="space-y-0.5 border-t border-dashed border-black/40 pt-2">
                {preview.showTaxBreakdown ? (
                  <div className="flex justify-between">
                    <span>{tSafe("admin.settings.receipt.sampleTax", "Tax 5%")}</span>
                    <span>1.00</span>
                  </div>
                ) : null}
                <div className="flex justify-between font-bold">
                  <span>{tSafe("admin.settings.receipt.sampleTotal", "Total")}</span>
                  <span>21.00</span>
                </div>
                {preview.showLoyaltyBalance ? (
                  <div className="flex justify-between">
                    <span>{tSafe("admin.settings.receipt.samplePoints", "Points balance")}</span>
                    <span>120</span>
                  </div>
                ) : null}
              </div>
              {preview.footer ? (
                <p className="border-t border-dashed border-black/40 pt-2 text-center whitespace-pre-line">
                  {preview.footer}
                </p>
              ) : null}
            </div>
          </CardContent>
        </Card>
      </div>

      <StickySaveFooter
        label={tSafe("admin.settings.general.save", "Save changes")}
        isSaving={props.isSaving}
        isDirty={props.isDirty}
        onSave={props.onSave}
      />
    </div>
  );
}

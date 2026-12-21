"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Lock } from "@/components/icons/i/lock";
import { Mail } from "@/components/icons/i/mail";
import { MessageSquareText } from "@/components/icons/i/message-square-text";
import { Printer } from "@/components/icons/i/printer";
import { Ticket } from "@/components/icons/i/ticket";
import { Vault } from "@/components/icons/i/vault";
import { Wallet } from "@/components/icons/i/wallet";
import { useShell } from "@/components/shell/shell-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import type { Settings } from "@/components/settings/types";
import { FeatureRow } from "@/components/settings/fields/feature-row";
import { Segmented } from "@/components/settings/fields/segmented";
import {
  SettingList,
  SettingRow,
  SettingSwitchItem,
  SettingUnit,
  SETTING_WARNING,
} from "@/components/settings/fields/setting-row";
import { isEmailConfigured, isSmsConfigured } from "@/components/settings/settings-sections";
import { MediaUploader, type UploadedMedia } from "@/components/ui/media-uploader";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { denominationsFor, normalizeDenominations } from "@/lib/pos/denominations";
import {
  POS_AD_IMAGE_FORMATS,
  POS_AD_IMAGE_MAX_MB,
  POS_AD_IMAGES_MAX,
  POS_PROMO_BANNERS_ENABLED,
  POS_DISCOUNT_CAP_PERCENT,
  POS_GRID_PRODUCTS,
  POS_IDLE_LOCK_MINUTES,
  POS_OFFLINE_HOURS,
  POS_SOUND_KEYS,
  POS_VARIANCE_LIMIT_MAX,
  KIOSK_EXPIRY_MINUTES,
  KIOSK_IDLE_SECONDS,
  KIOSK_MAX_OPEN_PER_KIOSK,
  type KioskHandoverSetting,
  normalizePosSettings,
  type OversellPolicy,
  type SalespersonMode,
  type PosSoundKey,
} from "@/lib/settings/sections/pos";
import { hidesScaleBarcodes } from "@/lib/settings/food-service-settings";
import { PosScaleBarcodesCard } from "./pos-scale-barcodes-card";
import { SettingsTabHeader } from "./settings-tab-header";
import { SharedFeaturesCard } from "./shared-features-card";
import { StickySaveFooter } from "./sticky-save-footer";

/**
 * Settings → Point of sale: how the till behaves. Ported from main-app's POS
 * tab: the access switches became the `pos.access` permission, payments and
 * deposits moved to Settings → Payments, the order prefix to Settings →
 * Numbering and each register's own prefix, the default counter to the
 * register a device picks. The sound preview buttons come back with T1's
 * till sounds.
 */
export function PosSettingsTab(props: {
  settings: Settings;
  isSaving: boolean;
  isDirty: boolean;
  updateField: (path: string, value: unknown) => void;
  onSave: () => void | Promise<unknown>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { settings, updateField } = props;
  const pos = normalizePosSettings(settings.pos);
  const emailReady = isEmailConfigured(settings);
  const smsReady = isSmsConfigured(settings);
  const hotel = useShell().features.includes("hotel.pms");

  const soundNames: Record<PosSoundKey, string> = {
    addToCart: tSafe("admin.settings.pos.soundAddToCart", "Item added"),
    payment: tSafe("admin.settings.pos.soundPayment", "Payment accepted"),
    orderComplete: tSafe("admin.settings.pos.soundOrderComplete", "Sale complete"),
    error: tSafe("admin.settings.pos.soundError", "Error or stock warning"),
  };

  const oversellOptions: readonly { id: OversellPolicy; label: string }[] = [
    { id: "product", label: tSafe("admin.settings.pos.oversellProduct", "Only products that allow it") },
    { id: "allow", label: tSafe("admin.settings.pos.oversellAllow", "Every product") },
  ];
  const salespersonOptions: readonly { id: SalespersonMode; label: string }[] = [
    { id: "off", label: tSafe("admin.settings.pos.salespersonOff", "Don't ask") },
    { id: "optional", label: tSafe("admin.settings.pos.salespersonOptional", "Optional") },
    { id: "required", label: tSafe("admin.settings.pos.salespersonRequired", "Required") },
  ];
  const kioskHandoverOptions: readonly { id: KioskHandoverSetting; label: string }[] = [
    { id: "at_payment", label: tSafe("kiosks.atPayment", "At payment") },
    { id: "separate", label: tSafe("kiosks.separate", "Separate handover") },
  ];

  return (
    <div className="space-y-4">
      <SettingsTabHeader
        title={tSafe("admin.settings.pos.title", "Point of sale")}
        description={tSafe(
          "admin.settings.pos.description",
          "How every POS behaves. Who may sell is the Point of sale permission of each role.",
        )}
      />

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("admin.settings.pos.atTheTill", "At the POS")}</CardTitle>
        </CardHeader>
        <CardContent>
          <SettingList>
            <SettingSwitchItem
              title={tSafe("admin.settings.pos.requireOpenRegister", "Require an open drawer to sell")}
              description={tSafe(
                "admin.settings.pos.requireOpenRegisterDesc",
                "Each register must open its drawer with a float before it can take a sale, so every sale lands in a session that is counted at closing.",
              )}
              checked={pos.requireOpenRegister}
              onCheckedChange={(on) => updateField("pos.requireOpenRegister", on)}
            />
            <SettingSwitchItem
              title={tSafe("admin.settings.pos.printedReceipts", "Print a receipt after every sale")}
              description={tSafe(
                "admin.settings.pos.printedReceiptsDesc",
                "Prints as soon as a sale is paid, to the register's printer or the browser's print dialog.",
              )}
              checked={pos.printedReceipts}
              onCheckedChange={(on) => updateField("pos.printedReceipts", on)}
            />
            <SettingSwitchItem
              title={tSafe("admin.settings.pos.openCashDrawer", "Open the cash drawer")}
              description={tSafe(
                "admin.settings.pos.openCashDrawerDesc",
                "Kick the cash drawer open when cash changes hands. Needs QZ Tray and a receipt printer with a drawer port, on registers marked as having a drawer.",
              )}
              checked={pos.openCashDrawer}
              onCheckedChange={(on) => updateField("pos.openCashDrawer", on)}
            />
            <SettingRow
              inputId="posDiscountCap"
              label={tSafe("admin.settings.pos.discountCap", "Largest discount")}
              hint={tSafe(
                "admin.settings.pos.discountCapHint",
                "The most a cashier may take off a line or a sale, for roles that may discount at all. 100% puts no cap on it.",
              )}
            >
              <NumberInput
                id="posDiscountCap"
                className="w-20 tabular-nums"
                min={POS_DISCOUNT_CAP_PERCENT.min}
                max={POS_DISCOUNT_CAP_PERCENT.max}
                step={1}
                value={pos.discountCapPercent}
                whenEmpty="keep"
                normalize={Math.trunc}
                onValueChange={(next) => {
                  if (next !== undefined) updateField("pos.discountCapPercent", next);
                }}
              />
              <SettingUnit>%</SettingUnit>
            </SettingRow>
            <SettingRow
              inputId="posGridProducts"
              label={tSafe("admin.settings.pos.gridProducts", "Products shown at the POS")}
              hint={tSafe(
                "admin.settings.pos.gridProductsHint",
                "The most products the POS lists under All, a category or a search. They load as the list is scrolled, so a large catalogue stays quick. 0 shows them all.",
              )}
            >
              <NumberInput
                id="posGridProducts"
                className="w-28 tabular-nums"
                min={POS_GRID_PRODUCTS.min}
                max={POS_GRID_PRODUCTS.max}
                step={1}
                value={pos.gridProducts}
                whenEmpty={POS_GRID_PRODUCTS.default}
                normalize={Math.trunc}
                onValueChange={(next) => updateField("pos.gridProducts", next ?? POS_GRID_PRODUCTS.default)}
              />
            </SettingRow>
            <SettingRow
              inputId="posOversell"
              label={tSafe("admin.settings.pos.oversell", "Selling past zero stock")}
              hint={tSafe(
                "admin.settings.pos.oversellHint",
                "Which products the POS may sell when the shelf count says none are left. Every oversell is reported. The back office never sells past zero.",
              )}
            >
              <span id="posOversellLabel" className="sr-only">
                {tSafe("admin.settings.pos.oversell", "Selling past zero stock")}
              </span>
              <Segmented
                labelledBy="posOversellLabel"
                className="w-full grid-cols-2"
                value={pos.oversellPolicy}
                options={oversellOptions}
                onChange={(value) => updateField("pos.oversellPolicy", value)}
              />
            </SettingRow>
            {/* G12: the salesperson named on a sale, for commission. */}
            <SettingRow
              inputId="posSalesperson"
              label={tSafe("admin.settings.pos.salesperson", "Salesperson on each sale")}
              hint={tSafe(
                "admin.settings.pos.salespersonHint",
                "Ask who made the sale on the floor (not always the cashier), at the POS and in the back office. Commission is worked out from it in Reports → Staff.",
              )}
            >
              <span id="posSalespersonLabel" className="sr-only">
                {tSafe("admin.settings.pos.salesperson", "Salesperson on each sale")}
              </span>
              <Segmented
                labelledBy="posSalespersonLabel"
                className="w-full grid-cols-3"
                value={pos.salespersonMode ?? "off"}
                options={salespersonOptions}
                onChange={(value) => updateField("pos.salespersonMode", value)}
              />
            </SettingRow>
            <SettingRow
              inputId="posDenominations"
              label={tSafe("admin.settings.pos.denominations", "Notes and coins")}
              hint={tSafe(
                "admin.settings.pos.denominationsHint",
                "What a cashier counts the drawer in when opening and closing a shift, separated by commas. Leave empty for the usual notes and coins of your currency.",
              )}
            >
              <DenominationsField
                key={pos.denominations.join(",")}
                value={pos.denominations}
                currency={settings.general?.defaultCurrency || "USD"}
                onChange={(next) => updateField("pos.denominations", next)}
              />
            </SettingRow>
            {/* Shift R4: a blind closing count, and the variance past which a close needs approval. */}
            <SettingSwitchItem
              title={tSafe("admin.settings.pos.blindClose", "Blind close")}
              description={tSafe(
                "admin.settings.pos.blindCloseDesc",
                "Cashiers count the drawer without seeing what it should hold; the difference shows once it is closed. Roles with \"See the expected cash when closing a drawer\" still see it.",
              )}
              checked={pos.blindClose}
              onCheckedChange={(on) => updateField("pos.blindClose", on)}
            />
            <SettingRow
              inputId="posVarianceLimit"
              label={tSafe("admin.settings.pos.varianceLimit", "Count difference needing approval")}
              hint={tSafe(
                "admin.settings.pos.varianceLimitHint",
                "A close whose count is off by more than this needs a note and the PIN of someone who may approve it. 0 asks no one.",
              )}
            >
              <NumberInput
                id="posVarianceLimit"
                className="w-28 tabular-nums"
                min={0}
                max={POS_VARIANCE_LIMIT_MAX}
                step={0.01}
                value={pos.varianceApprovalLimit}
                whenEmpty="keep"
                onValueChange={(next) => {
                  if (next !== undefined) updateField("pos.varianceApprovalLimit", next);
                }}
              />
            </SettingRow>
            {/* Shift R6: the float a shift starts from, and the most it opens with without a note. */}
            <SettingRow
              inputId="posDefaultFloat"
              label={tSafe("admin.settings.pos.defaultFloat", "Default float")}
              hint={tSafe(
                "admin.settings.pos.defaultFloatHint",
                "What a new shift's float starts at when the last shift left nothing to go by. 0 starts it empty.",
              )}
            >
              <NumberInput
                id="posDefaultFloat"
                className="w-28 tabular-nums"
                min={0}
                max={POS_VARIANCE_LIMIT_MAX}
                step={0.01}
                value={pos.defaultFloat}
                whenEmpty="keep"
                onValueChange={(next) => {
                  if (next !== undefined) updateField("pos.defaultFloat", next);
                }}
              />
            </SettingRow>
            <SettingRow
              inputId="posMaxFloat"
              label={tSafe("admin.settings.pos.maxFloat", "Largest float")}
              hint={tSafe(
                "admin.settings.pos.maxFloatHint",
                "A drawer opened with more than this needs a note saying why. 0 puts no limit on it.",
              )}
            >
              <NumberInput
                id="posMaxFloat"
                className="w-28 tabular-nums"
                min={0}
                max={POS_VARIANCE_LIMIT_MAX}
                step={0.01}
                value={pos.maxFloat}
                whenEmpty="keep"
                onValueChange={(next) => {
                  if (next !== undefined) updateField("pos.maxFloat", next);
                }}
              />
            </SettingRow>
          </SettingList>
        </CardContent>
      </Card>

      {/* Self-order kiosks are a restaurant's, and a hotel never has the restaurant: the card leaves a hotel's page as Settings →
          Kiosks leaves its menu (settings-types.ts). */}
      {hotel ? null : (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Ticket className="h-4 w-4" />
            {tSafe("kiosks.title", "Kiosks")}
          </CardTitle>
          <CardDescription>
            {tSafe(
              "kiosks.description",
              "Customer kiosks create orders for a cashier to settle at the POS.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <SettingList>
            <SettingSwitchItem
              title={tSafe("kiosks.enabled", "Enable kiosk ordering")}
              checked={pos.kiosk.enabled}
              onCheckedChange={(on) => updateField("pos.kiosk.enabled", on)}
            />
            <SettingRow
              inputId="kioskExpiryMinutes"
              label={tSafe("kiosks.expiry", "Unpaid-order expiry")}
            >
              <NumberInput
                id="kioskExpiryMinutes"
                className="w-20 tabular-nums"
                min={KIOSK_EXPIRY_MINUTES.min}
                max={KIOSK_EXPIRY_MINUTES.max}
                step={1}
                value={pos.kiosk.expiryMinutes}
                whenEmpty={KIOSK_EXPIRY_MINUTES.default}
                normalize={Math.trunc}
                onValueChange={(next) => updateField("pos.kiosk.expiryMinutes", next ?? KIOSK_EXPIRY_MINUTES.default)}
              />
              <SettingUnit>{tSafe("admin.settings.pos.minutes", "minutes")}</SettingUnit>
            </SettingRow>
            <SettingRow
              inputId="kioskMaxOpen"
              label={tSafe("kiosks.maxOpen", "Maximum open orders per kiosk")}
            >
              <NumberInput
                id="kioskMaxOpen"
                className="w-20 tabular-nums"
                min={KIOSK_MAX_OPEN_PER_KIOSK.min}
                max={KIOSK_MAX_OPEN_PER_KIOSK.max}
                step={1}
                value={pos.kiosk.maxOpenPerKiosk}
                whenEmpty={KIOSK_MAX_OPEN_PER_KIOSK.default}
                normalize={Math.trunc}
                onValueChange={(next) => updateField("pos.kiosk.maxOpenPerKiosk", next ?? KIOSK_MAX_OPEN_PER_KIOSK.default)}
              />
            </SettingRow>
            <SettingRow
              inputId="kioskHandover"
              label={tSafe("kiosks.handover", "Hand over goods")}
            >
              <span id="kioskHandoverLabel" className="sr-only">
                {tSafe("kiosks.handover", "Hand over goods")}
              </span>
              <Segmented
                labelledBy="kioskHandoverLabel"
                className="w-full grid-cols-2"
                value={pos.kiosk.handover}
                options={kioskHandoverOptions}
                onChange={(value) => updateField("pos.kiosk.handover", value)}
              />
            </SettingRow>
            <SettingSwitchItem
              title={tSafe("kiosks.printTicket", "Print a customer ticket")}
              checked={pos.kiosk.printTicket}
              onCheckedChange={(on) => updateField("pos.kiosk.printTicket", on)}
            />
            <SettingRow
              inputId="kioskIdleSeconds"
              label={tSafe("kiosks.idle", "Idle reset")}
            >
              <NumberInput
                id="kioskIdleSeconds"
                className="w-20 tabular-nums"
                min={KIOSK_IDLE_SECONDS.min}
                max={KIOSK_IDLE_SECONDS.max}
                step={1}
                value={pos.kiosk.idleSeconds}
                whenEmpty={KIOSK_IDLE_SECONDS.default}
                normalize={Math.trunc}
                onValueChange={(next) => updateField("pos.kiosk.idleSeconds", next ?? KIOSK_IDLE_SECONDS.default)}
              />
              <SettingUnit>{tSafe("kiosks.seconds", "seconds")}</SettingUnit>
            </SettingRow>
            <SettingRow
              inputId="kioskTicketFooter"
              label={tSafe("kiosks.ticketFooter", "Ticket footer")}
            >
              <Input
                id="kioskTicketFooter"
                className="w-full"
                maxLength={200}
                value={pos.kiosk.ticketFooter}
                onChange={(event) => updateField("pos.kiosk.ticketFooter", event.target.value)}
              />
            </SettingRow>
          </SettingList>
        </CardContent>
      </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("admin.settings.pos.security", "Locking and offline selling")}</CardTitle>
        </CardHeader>
        <CardContent>
          <SettingList>
            <SettingRow
              inputId="posIdleLock"
              label={tSafe("admin.settings.pos.idleLock", "Lock the POS when idle")}
              hint={tSafe(
                "admin.settings.pos.idleLockHint",
                "After this many minutes without a touch the POS locks until a cashier types their PIN. 0 never locks it. Locking needs a connection; offline the POS stays with its last cashier.",
              )}
            >
              <NumberInput
                id="posIdleLock"
                className="w-20 tabular-nums"
                min={POS_IDLE_LOCK_MINUTES.min}
                max={POS_IDLE_LOCK_MINUTES.max}
                step={1}
                value={pos.idleLockMinutes}
                whenEmpty={0}
                normalize={Math.trunc}
                onValueChange={(next) => updateField("pos.idleLockMinutes", next ?? 0)}
              />
              <SettingUnit>{tSafe("admin.settings.pos.minutes", "minutes")}</SettingUnit>
            </SettingRow>
            <SettingRow
              inputId="posOfflineHours"
              label={tSafe("admin.settings.pos.offlineWindow", "Offline selling window")}
              hint={tSafe(
                "admin.settings.pos.offlineWindowHint",
                "How long a register keeps selling with no connection after it last reached the server. After that it locks until it can sign in again. Between {min} and {max} hours.",
                { min: POS_OFFLINE_HOURS.min, max: POS_OFFLINE_HOURS.max },
              )}
            >
              <NumberInput
                id="posOfflineHours"
                className="w-20 tabular-nums"
                min={POS_OFFLINE_HOURS.min}
                max={POS_OFFLINE_HOURS.max}
                step={1}
                value={pos.offlineHours}
                whenEmpty={POS_OFFLINE_HOURS.default}
                normalize={Math.trunc}
                onValueChange={(next) => updateField("pos.offlineHours", next ?? POS_OFFLINE_HOURS.default)}
              />
              <SettingUnit>{tSafe("admin.settings.pos.offlineWindowUnit", "hours")}</SettingUnit>
            </SettingRow>
          </SettingList>
        </CardContent>
      </Card>

      {/* CRM 2 P43: the scale's label barcodes: a grocer's, so a food-service shop's page leaves them out unless they are on. */}
      {hidesScaleBarcodes((settings as { businessType?: string }).businessType) && !pos.scaleBarcodes.enabled ? null : (
        <PosScaleBarcodesCard settings={settings} updateField={updateField} />
      )}

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("admin.settings.pos.receiptSending", "Sending receipts")}</CardTitle>
          <CardDescription>
            {tSafe("admin.settings.pos.receiptSendingDesc", "Whether the POS offers to send the receipt to the customer.")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <SettingList>
            <FeatureRow
              icon={Mail}
              title={tSafe("admin.settings.pos.receiptByEmail", "By email")}
              description={
                emailReady ? (
                  tSafe("admin.settings.pos.receiptByEmailDesc", "The cashier types the customer's address, or uses the one on file.")
                ) : (
                  <span className={SETTING_WARNING}>
                    {tSafe("admin.settings.pos.emailNotReady", "Email is not set up yet (Settings → Email), so the POS cannot send one.")}
                  </span>
                )
              }
              checked={pos.receiptSending.email}
              onCheckedChange={(on) => updateField("pos.receiptSending.email", on)}
            />
            <FeatureRow
              icon={MessageSquareText}
              title={tSafe("admin.settings.pos.receiptBySms", "By text message")}
              description={
                smsReady ? (
                  tSafe("admin.settings.pos.receiptBySmsDesc", "A short message with the total and a link to the receipt.")
                ) : (
                  <span className={SETTING_WARNING}>
                    {tSafe("admin.settings.pos.smsNotReady", "Text messages are not set up yet (Settings → SMS), so the POS cannot send one.")}
                  </span>
                )
              }
              checked={pos.receiptSending.sms}
              onCheckedChange={(on) => updateField("pos.receiptSending.sms", on)}
            />
          </SettingList>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("admin.settings.pos.quickKeys", "Quick keys")}</CardTitle>
          <CardDescription>
            {tSafe(
              "admin.settings.pos.quickKeysDesc",
              "The products every POS shows first, for one-tap selling. They are arranged at the POS, by anyone whose role may give discounts.",
            )}
          </CardDescription>
          <CardAction>
            <Badge variant="secondary" className="tabular-nums">
              {tSafe("admin.settings.pos.quickKeysCount", "{count, plural, =0 {None yet} one {# product} other {# products}}", {
                count: pos.quickKeys.length,
              })}
            </Badge>
          </CardAction>
        </CardHeader>
        {pos.quickKeys.length > 0 ? (
          <CardContent>
            <Button type="button" variant="outline" size="sm" onClick={() => updateField("pos.quickKeys", [])}>
              {tSafe("admin.settings.pos.quickKeysClear", "Clear the quick keys")}
            </Button>
          </CardContent>
        ) : null}
      </Card>

      {/* Put away for now with the till's banners (POS_PROMO_BANNERS_ENABLED); the stored list stays. */}
      {POS_PROMO_BANNERS_ENABLED ? (
        <Card>
          <CardHeader>
            <CardTitle>{tSafe("admin.settings.pos.promoBanners", "Promotion banners")}</CardTitle>
            <CardDescription>
              {tSafe(
                "admin.settings.pos.promoBannersDesc",
                "Shown one after another, like a slider, over the totals in the POS's Aisle layout, where the customer can see them. Up to {max} images, about 800 × 900 px; drag them to change the order.",
                { max: POS_AD_IMAGES_MAX },
              )}
            </CardDescription>
            <CardAction>
              <Badge variant="secondary" className="tabular-nums">
                {tSafe("admin.settings.pos.promoBannersCount", "{count, plural, =0 {None yet} one {# banner} other {# banners}}", {
                  count: pos.adImages.length,
                })}
              </Badge>
            </CardAction>
          </CardHeader>
          <CardContent>
            <MediaUploader
              value={pos.adImages.map((url, position): UploadedMedia => ({ _id: url, url, type: "image", mimeType: "image/*", position }))}
              onChange={(items) =>
                updateField(
                  "pos.adImages",
                  [...items]
                    .filter((item) => item.type === "image")
                    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
                    .map((item) => item.url),
                )
              }
              maxFiles={POS_AD_IMAGES_MAX}
              acceptTypes={["image"]}
              allowedFileExtensions={[...POS_AD_IMAGE_FORMATS]}
              maxImageSizeMB={POS_AD_IMAGE_MAX_MB}
              allowMediaLibrary
              showCoverBadge={false}
              coverHint={false}
            />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("admin.settings.pos.sound", "Sounds")}</CardTitle>
          <CardDescription>{tSafe("admin.settings.pos.soundDesc", "Played on the register as a cashier works.")}</CardDescription>
          <CardAction>
            <Switch
              checked={pos.sounds.enabled}
              aria-label={tSafe("admin.settings.pos.sound", "Sounds")}
              onCheckedChange={(on) => updateField("pos.sounds.enabled", on)}
            />
          </CardAction>
        </CardHeader>
        {pos.sounds.enabled ? (
          <CardContent>
            <div className="@container">
              <div className="bg-border grid gap-px overflow-hidden rounded-lg border @lg:grid-cols-2">
                <div className="bg-card flex flex-col gap-3 p-4 @xl:flex-row @xl:items-center @xl:gap-6 @lg:col-span-2">
                  <p className="min-w-0 flex-1 text-sm font-medium">
                    {tSafe("admin.settings.pos.soundVolume", "Volume")}
                  </p>
                  <div className="flex shrink-0 items-center gap-3 @xl:w-72">
                    <Slider
                      aria-label={tSafe("admin.settings.pos.soundVolume", "Volume")}
                      className="flex-1"
                      value={[pos.sounds.volume]}
                      min={0}
                      max={100}
                      step={5}
                      onValueChange={([next]) => updateField("pos.sounds.volume", next)}
                    />
                    <span className="text-muted-foreground w-12 text-end text-sm tabular-nums">
                      {new Intl.NumberFormat(locale, { style: "percent" }).format(pos.sounds.volume / 100)}
                    </span>
                  </div>
                </div>
                {POS_SOUND_KEYS.map((key) => (
                  <label key={key} className="bg-card flex min-h-14 cursor-pointer items-center gap-3 px-4">
                    <span className="min-w-0 flex-1 text-sm font-medium">{soundNames[key]}</span>
                    <Switch
                      checked={pos.sounds[key]}
                      aria-label={soundNames[key]}
                      onCheckedChange={(next) => updateField(`pos.sounds.${key}`, next)}
                    />
                  </label>
                ))}
              </div>
            </div>
          </CardContent>
        ) : null}
      </Card>

      <p className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="inline-flex items-center gap-1">
          <Wallet className="h-3.5 w-3.5" />
          {tSafe("admin.settings.pos.seeTenders", "Ways to pay and deposits: Settings → Payments.")}
        </span>
        <span className="inline-flex items-center gap-1">
          <Printer className="h-3.5 w-3.5" />
          {tSafe("admin.settings.pos.seeRegisters", "Printers and cash drawers: Settings → Registers.")}
        </span>
        <span className="inline-flex items-center gap-1">
          <Vault className="h-3.5 w-3.5" />
          {tSafe("admin.settings.pos.seeNumbering", "Sale numbers: Settings → Numbering.")}
        </span>
        <span className="inline-flex items-center gap-1">
          <Lock className="h-3.5 w-3.5" />
          {tSafe("admin.settings.pos.seePins", "Cashier PINs: each person's profile, or their staff page.")}
        </span>
      </p>

      <SharedFeaturesCard section="pos" values={pos as unknown as Record<string, unknown>} updateField={updateField} industry={(settings as { businessType?: string }).businessType} />

      <StickySaveFooter
        label={tSafe("admin.settings.general.save", "Save changes")}
        isSaving={props.isSaving}
        isDirty={props.isDirty}
        onSave={props.onSave}
      />
    </div>
  );
}

/**
 * Shift R2: the notes and coins, typed as a comma-separated list and saved
 * when the field is left. Empty shows the currency's built-in list as the
 * placeholder, which is what the till then uses.
 */
function DenominationsField({ value, currency, onChange }: { value: number[]; currency: string; onChange: (next: number[]) => void }) {
  const [text, setText] = useState(value.join(", "));
  const builtIn = denominationsFor(currency);
  return (
    <Input
      id="posDenominations"
      className="w-full tabular-nums"
      inputMode="decimal"
      value={text}
      placeholder={builtIn.join(", ")}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        const next = normalizeDenominations(
          text.split(/[,\s]+/).filter(Boolean).map(Number).filter((amount) => Number.isFinite(amount)),
          currency,
        );
        setText(next.join(", "));
        if (next.join(",") !== value.join(",")) onChange(next);
      }}
    />
  );
}

"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Package } from "@/components/icons/i/package";
import { Wallet } from "@/components/icons/i/wallet";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { Settings } from "@/components/settings/types";
import {
  SettingList,
  SettingRow,
  SettingSwitchItem,
  SettingUnit,
  SETTING_WARNING,
} from "@/components/settings/fields/setting-row";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient } from "@/lib/api/client";
import { formatGiftCardCode } from "@/lib/gift-cards/gift-card-rules";
import { currencyMinorUnitExponent, formatCurrency, quantizeToCurrency } from "@/lib/intl/money";
import { cn } from "@/lib/utils";
import {
  GIFT_CARD_BOUNDS,
  GIFT_CARD_CHARSETS,
  normalizeGiftCardSettings,
  type GiftCardCharset,
} from "@/lib/settings/sections/gift-cards";
import { isTenderEnabled } from "@/lib/settings/sections/tenders";
import { SettingsTabHeader } from "./settings-tab-header";
import { StickySaveFooter } from "./sticky-save-footer";

/** The placeholder each character set's preview is built from. */
const PREVIEW_CHARACTER: Record<GiftCardCharset, string> = {
  alphanumeric: "X",
  numeric: "9",
};

/**
 * Settings → Gift cards: whether the till sells and takes gift cards, what
 * their codes look like, the amounts a card may hold, how long a new card
 * lasts and whether it carries a PIN, and what happens as it expires (R7: a
 * reload's date, the reminder, breakage — off unless the owner's accountant
 * says so, with its warning). Cards are sold through a product of
 * kind "Gift card"; the till takes them while "Accept gift cards as payment"
 * is on and the Gift card payment is on in Settings → Payments. Selling and
 * taking are separate switches (R4): turning taking off asks first
 * (useConfirmGiftCardsNotTaken).
 *
 * Above them, "Gift cards" switches the whole feature (2026-10-27): off, the
 * rest is greyed out (it keeps its values for when it is on again) and the
 * tab says how many cards still hold money; turning it off asks first
 * (useConfirmGiftCardsOff).
 */
export function GiftCardsSettingsTab(props: {
  settings: Settings;
  isSaving: boolean;
  isDirty: boolean;
  updateField: (path: string, value: unknown) => void;
  onSave: () => void | Promise<unknown>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { settings, updateField } = props;
  const giftCards = normalizeGiftCardSettings(settings.giftCards);
  const featureOn = giftCards.featureEnabled;
  // Off: what the cards still hold, read once (counts and totals only).
  const [held, setHeld] = useState<{ currency: string; cards: number; amount: number } | null>(null);
  useEffect(() => {
    if (featureOn) return;
    let live = true;
    apiClient
      .get<{ currency: string; cards: number; amount: number }>("/api/gift-cards/outstanding")
      .then((answer) => live && setHeld(answer))
      .catch(() => live && setHeld(null));
    return () => {
      live = false;
    };
  }, [featureOn]);
  const format = giftCards.codeFormat;
  const currency = settings.general?.defaultCurrency || "USD";
  const decimals = currencyMinorUnitExponent(currency);
  const tenderOn = isTenderEnabled(settings.tenders, "gift_card");

  // The prefix as typed (the reader would fall back to the default on a bad one).
  const typedPrefix = settings.giftCards?.codeFormat?.prefix;
  const prefix = typeof typedPrefix === "string" ? typedPrefix : format.prefix;
  // The amounts as typed: the reader lifts a largest amount below the smallest.
  const minValue = typeof settings.giftCards?.minValue === "number" ? settings.giftCards.minValue : giftCards.minValue;
  const maxValue = typeof settings.giftCards?.maxValue === "number" ? settings.giftCards.maxValue : giftCards.maxValue;
  const amountProblem =
    maxValue < minValue
      ? tSafe("admin.settings.giftCards.maxBelowMin", "The largest amount cannot be below the smallest.")
      : null;

  const preview = formatGiftCardCode(prefix + PREVIEW_CHARACTER[format.charset].repeat(format.length), {
    groupSize: format.groupSize,
    prefix,
  });

  const charsetLabels: Record<GiftCardCharset, string> = {
    alphanumeric: tSafe("admin.settings.giftCards.charsetAlphanumeric", "Letters and numbers"),
    numeric: tSafe("admin.settings.giftCards.charsetNumeric", "Numbers only"),
  };

  const moneyStep = 10 ** -decimals;
  const toMoney = (value: number) => quantizeToCurrency(value, currency);

  return (
    <div className="space-y-4">
      <SettingsTabHeader
        title={tSafe("admin.settings.giftCards.title", "Gift cards")}
        description={tSafe(
          "admin.settings.giftCards.description",
          "Whether the POS sells and takes gift cards, what their codes look like, the amounts a card may hold and how long it lasts.",
        )}
      />

      <Card>
        <CardContent>
          <SettingList>
            <SettingSwitchItem
              title={tSafe("admin.settings.giftCards.featureEnabled", "Gift cards")}
              description={
                featureOn ? (
                  tSafe(
                    "admin.settings.giftCards.featureEnabledDesc",
                    "Sell and take gift cards. Switching this off hides them everywhere: no card can be sold, reloaded or spent until you switch it on again, and each card then gets back the days it was off.",
                  )
                ) : (
                  <span className={SETTING_WARNING} data-testid="gift-cards-off-note">
                    {tSafe("admin.settings.giftCards.featureOff", "Off: gift cards are hidden everywhere and no card can be sold, reloaded or spent.")}
                    {held && held.cards > 0
                      ? ` ${tSafe(
                          "admin.settings.giftCards.featureOffHeld",
                          "Cards holding money: {cards}, {amount} in all. That money is still owed; the cards work again when you switch this on, each with the days it was off added.",
                          { cards: held.cards, amount: formatCurrency(held.amount, held.currency, locale) },
                        )}`
                      : null}
                  </span>
                )
              }
              checked={featureOn}
              onCheckedChange={(on) => updateField("giftCards.featureEnabled", on)}
            />
          </SettingList>
        </CardContent>
      </Card>

      {/* Off: the rest keeps its values for when gift cards are on again. */}
      <fieldset disabled={!featureOn} className={cn("min-w-0 space-y-4", !featureOn && "opacity-60")}>
        <Card>
          <CardContent>
            <SettingList>
              <SettingSwitchItem
                title={tSafe("admin.settings.giftCards.enabled", "Sell and reload gift cards")}
                description={tSafe(
                  "admin.settings.giftCards.enabledDesc",
                  "The POS sells new cards and tops up old ones. Switching this off does not stop customers spending the cards they hold.",
                )}
                checked={giftCards.enabled}
                onCheckedChange={(on) => updateField("giftCards.enabled", on)}
              />
              <SettingSwitchItem
                title={tSafe("admin.settings.giftCards.acceptRedemption", "Accept gift cards as payment")}
                description={
                  !giftCards.acceptRedemption ? (
                    <span className={SETTING_WARNING}>
                      {tSafe(
                        "admin.settings.giftCards.acceptOff",
                        "Customers cannot pay with the cards they hold. What those cards hold is still owed.",
                      )}
                    </span>
                  ) : !tenderOn ? (
                    <span className={SETTING_WARNING}>
                      {tSafe(
                        "admin.settings.giftCards.tenderOff",
                        "The POS cannot take cards as payment until Gift card is switched on in Settings → Payments.",
                      )}
                    </span>
                  ) : (
                    tSafe(
                      "admin.settings.giftCards.acceptRedemptionDesc",
                      "Customers pay with a card's balance at the POS, in part or in full.",
                    )
                  )
                }
                checked={giftCards.acceptRedemption}
                onCheckedChange={(on) => updateField("giftCards.acceptRedemption", on)}
              />
            </SettingList>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{tSafe("admin.settings.giftCards.codeFormat", "Card codes")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <SettingList>
              <SettingRow
                inputId="giftCardCharset"
                label={tSafe("admin.settings.giftCards.charset", "Characters")}
                hint={tSafe(
                  "admin.settings.giftCards.charsetHint",
                  "Letters and numbers leave out the ones easily misread (0 and O, 1, I and L).",
                )}
              >
                <Select value={format.charset} onValueChange={(value) => updateField("giftCards.codeFormat.charset", value)}>
                  <SelectTrigger id="giftCardCharset" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {GIFT_CARD_CHARSETS.map((charset) => (
                      <SelectItem key={charset} value={charset}>
                        {charsetLabels[charset]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </SettingRow>
              <SettingRow
                inputId="giftCardLength"
                label={tSafe("admin.settings.giftCards.length", "Length")}
                hint={tSafe(
                  "admin.settings.giftCards.lengthHint",
                  "Random characters in each code, the prefix not counted. Between {min} and {max}.",
                  { min: GIFT_CARD_BOUNDS.length.min, max: GIFT_CARD_BOUNDS.length.max },
                )}
              >
                <NumberInput
                  id="giftCardLength"
                  className="w-24 tabular-nums"
                  min={GIFT_CARD_BOUNDS.length.min}
                  max={GIFT_CARD_BOUNDS.length.max}
                  step={1}
                  value={format.length}
                  whenEmpty="keep"
                  normalize={Math.trunc}
                  onValueChange={(next) => {
                    if (next !== undefined) updateField("giftCards.codeFormat.length", next);
                  }}
                />
                <SettingUnit>{tSafe("admin.settings.giftCards.characters", "characters")}</SettingUnit>
              </SettingRow>
              <SettingRow
                inputId="giftCardGroupSize"
                label={tSafe("admin.settings.giftCards.groupSize", "Group size")}
                hint={tSafe(
                  "admin.settings.giftCards.groupSizeHint",
                  "Codes are printed in groups of this many characters, joined by dashes. 0 prints one block.",
                )}
              >
                <NumberInput
                  id="giftCardGroupSize"
                  className="w-24 tabular-nums"
                  min={GIFT_CARD_BOUNDS.groupSize.min}
                  max={GIFT_CARD_BOUNDS.groupSize.max}
                  step={1}
                  value={format.groupSize}
                  whenEmpty={0}
                  normalize={Math.trunc}
                  onValueChange={(next) => updateField("giftCards.codeFormat.groupSize", next ?? 0)}
                />
                <SettingUnit>{tSafe("admin.settings.giftCards.characters", "characters")}</SettingUnit>
              </SettingRow>
              <SettingRow
                inputId="giftCardPrefix"
                label={tSafe("admin.settings.giftCards.prefix", "Prefix")}
                hint={tSafe(
                  "admin.settings.giftCards.prefixHint",
                  "Up to {max} letters and digits before every code. Leave it empty for none.",
                  { max: GIFT_CARD_BOUNDS.prefix },
                )}
              >
                <Input
                  id="giftCardPrefix"
                  className="w-28 font-mono uppercase"
                  maxLength={GIFT_CARD_BOUNDS.prefix}
                  autoComplete="off"
                  value={prefix}
                  onChange={(event) =>
                    updateField(
                      "giftCards.codeFormat.prefix",
                      event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, GIFT_CARD_BOUNDS.prefix),
                    )
                  }
                />
              </SettingRow>
            </SettingList>
            <p className="text-muted-foreground text-sm">
              {tSafe("admin.settings.giftCards.preview", "A code looks like")}{" "}
              <span className="text-foreground font-mono break-all" data-testid="gift-card-code-preview">
                {preview}
              </span>
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{tSafe("admin.settings.giftCards.amounts", "Amounts and expiry")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <SettingList>
              <SettingRow
                inputId="giftCardMinValue"
                label={tSafe("admin.settings.giftCards.minValue", "Smallest amount")}
                hint={tSafe("admin.settings.giftCards.minValueHint", "The least a card may be sold or topped up for.")}
              >
                <NumberInput
                  id="giftCardMinValue"
                  className="w-32 tabular-nums"
                  min={GIFT_CARD_BOUNDS.value.min}
                  max={GIFT_CARD_BOUNDS.value.max}
                  step={moneyStep}
                  value={minValue}
                  whenEmpty="keep"
                  normalize={toMoney}
                  onValueChange={(next) => {
                    if (next !== undefined) updateField("giftCards.minValue", next);
                  }}
                />
                <SettingUnit>{currency}</SettingUnit>
              </SettingRow>
              <SettingRow
                inputId="giftCardMaxValue"
                label={tSafe("admin.settings.giftCards.maxValue", "Largest amount")}
                hint={tSafe("admin.settings.giftCards.maxValueHint", "The most one card may hold, top-ups included.")}
              >
                <NumberInput
                  id="giftCardMaxValue"
                  className="w-32 tabular-nums"
                  min={GIFT_CARD_BOUNDS.value.min}
                  max={GIFT_CARD_BOUNDS.value.max}
                  step={moneyStep}
                  value={maxValue}
                  whenEmpty="keep"
                  normalize={toMoney}
                  onValueChange={(next) => {
                    if (next !== undefined) updateField("giftCards.maxValue", next);
                  }}
                />
                <SettingUnit>{currency}</SettingUnit>
              </SettingRow>
              <SettingRow
                inputId="giftCardExpiry"
                label={tSafe("admin.settings.giftCards.defaultExpiry", "A new card expires after")}
                hint={tSafe(
                  "admin.settings.giftCards.defaultExpiryHint",
                  "Counted from the day the card is sold; it lasts to the end of its last day. 0 means cards never expire.",
                )}
              >
                <NumberInput
                  id="giftCardExpiry"
                  className="w-24 tabular-nums"
                  min={GIFT_CARD_BOUNDS.defaultExpiryDays.min}
                  max={GIFT_CARD_BOUNDS.defaultExpiryDays.max}
                  step={1}
                  value={giftCards.defaultExpiryDays}
                  whenEmpty={0}
                  normalize={Math.trunc}
                  onValueChange={(next) => updateField("giftCards.defaultExpiryDays", next ?? 0)}
                />
                <SettingUnit>{tSafe("admin.settings.giftCards.days", "days")}</SettingUnit>
              </SettingRow>
              <SettingRow
                inputId="giftCardRefundExtension"
                label={tSafe("admin.settings.giftCards.refundExtension", "An expired card given money back lasts")}
                hint={tSafe(
                  "admin.settings.giftCards.refundExtensionHint",
                  "A return puts what an expired card paid back on that card, never as cash, and the card lasts this many days from the return. Between {min} and {max}.",
                  { min: GIFT_CARD_BOUNDS.refundExtensionDays.min, max: GIFT_CARD_BOUNDS.refundExtensionDays.max },
                )}
              >
                <NumberInput
                  id="giftCardRefundExtension"
                  className="w-24 tabular-nums"
                  min={GIFT_CARD_BOUNDS.refundExtensionDays.min}
                  max={GIFT_CARD_BOUNDS.refundExtensionDays.max}
                  step={1}
                  value={giftCards.refundExtensionDays}
                  whenEmpty="keep"
                  normalize={Math.trunc}
                  onValueChange={(next) => {
                    if (next !== undefined) updateField("giftCards.refundExtensionDays", next);
                  }}
                />
                <SettingUnit>{tSafe("admin.settings.giftCards.days", "days")}</SettingUnit>
              </SettingRow>
              <SettingSwitchItem
                title={tSafe("admin.settings.giftCards.pinRequired", "Ask for a PIN")}
                description={tSafe(
                  "admin.settings.giftCards.pinRequiredLengthDesc",
                  "Every new card gets a {length}-digit PIN printed with its code; paying with the card asks for it.",
                  { length: giftCards.pinLength },
                )}
                checked={giftCards.pinRequired}
                onCheckedChange={(on) => updateField("giftCards.pinRequired", on)}
              />
              {giftCards.pinRequired ? (
                <SettingRow
                  inputId="giftCardPinLength"
                  label={tSafe("admin.settings.giftCards.pinLength", "PIN length")}
                  hint={tSafe(
                    "admin.settings.giftCards.pinLengthHint",
                    "Digits in a new card's PIN, between {min} and {max}. Cards already sold keep their PIN. A longer PIN is harder to guess.",
                    { min: GIFT_CARD_BOUNDS.pinLength.min, max: GIFT_CARD_BOUNDS.pinLength.max },
                  )}
                >
                  <NumberInput
                    id="giftCardPinLength"
                    className="w-24 tabular-nums"
                    min={GIFT_CARD_BOUNDS.pinLength.min}
                    max={GIFT_CARD_BOUNDS.pinLength.max}
                    step={1}
                    value={giftCards.pinLength}
                    whenEmpty="keep"
                    normalize={Math.trunc}
                    onValueChange={(next) => {
                      if (next !== undefined) updateField("giftCards.pinLength", next);
                    }}
                  />
                  <SettingUnit>{tSafe("admin.settings.giftCards.digits", "digits")}</SettingUnit>
                </SettingRow>
              ) : null}
            </SettingList>
            {amountProblem ? <p className={`text-sm ${SETTING_WARNING}`}>{amountProblem}</p> : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{tSafe("admin.settings.giftCards.expiryTitle", "When a card expires")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <SettingList>
              <SettingSwitchItem
                title={tSafe("admin.settings.giftCards.reloadExtendsExpiry", "A reload extends the expiry")}
                description={tSafe(
                  "admin.settings.giftCards.reloadExtendsExpiryDesc",
                  "Topping up a card gives it at least the expiry of a card sold that day. A card's expiry is never shortened.",
                )}
                checked={giftCards.reloadExtendsExpiry}
                onCheckedChange={(on) => updateField("giftCards.reloadExtendsExpiry", on)}
              />
              <SettingRow
                inputId="giftCardReminder"
                label={tSafe("admin.settings.giftCards.expiryReminder", "Remind the holder before expiry")}
                hint={tSafe(
                  "admin.settings.giftCards.expiryReminderHint",
                  "Emails a card that still has money on it once, this many days before it expires: to the address its code was sent to, else to its buyer. It never contains the code or PIN. 0 sends no reminder. Needs email set up.",
                )}
              >
                <NumberInput
                  id="giftCardReminder"
                  className="w-24 tabular-nums"
                  min={GIFT_CARD_BOUNDS.expiryReminderDays.min}
                  max={GIFT_CARD_BOUNDS.expiryReminderDays.max}
                  step={1}
                  value={giftCards.expiryReminderDays}
                  whenEmpty={0}
                  normalize={Math.trunc}
                  onValueChange={(next) => updateField("giftCards.expiryReminderDays", next ?? 0)}
                />
                <SettingUnit>{tSafe("admin.settings.giftCards.days", "days")}</SettingUnit>
              </SettingRow>
              <SettingSwitchItem
                title={tSafe("admin.settings.giftCards.breakageOnExpiry", "Book expired cards as income (breakage)")}
                description={
                  <span className={giftCards.breakageOnExpiry ? SETTING_WARNING : undefined}>
                    {giftCards.breakageOnExpiry
                      ? tSafe(
                          "admin.settings.giftCards.breakageOn",
                          "On: once a day, each expired card that still has money on it is set to 0 and that money is booked as Gift card breakage income. This includes cards that expired before you switched it on. Only blocked cards are left alone.",
                        )
                      : tSafe(
                          "admin.settings.giftCards.breakageOff",
                          "Off: money left on an expired card stays owed to its holder in the books. Ask your accountant before switching this on: whether unspent gift card money may be kept as income depends on the law where you trade.",
                        )}
                  </span>
                }
                checked={giftCards.breakageOnExpiry}
                onCheckedChange={(on) => updateField("giftCards.breakageOnExpiry", on)}
              />
            </SettingList>
          </CardContent>
        </Card>
      </fieldset>

      <p className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="inline-flex items-center gap-1">
          <Wallet className="h-3.5 w-3.5" />
          {tSafe(
            "admin.settings.giftCards.seeTenders",
            "Taking cards as payment: switch on Gift card in Settings → Payments.",
          )}
        </span>
        <span className="inline-flex items-center gap-1">
          <Package className="h-3.5 w-3.5" />
          {tSafe(
            "admin.settings.giftCards.seeProduct",
            "Cards are sold through a product of kind \"Gift card\".",
          )}
        </span>
      </p>

      <StickySaveFooter
        label={tSafe("admin.settings.general.save", "Save changes")}
        isSaving={props.isSaving}
        isDirty={props.isDirty}
        disabled={amountProblem ? true : undefined}
        onSave={props.onSave}
      />
    </div>
  );
}

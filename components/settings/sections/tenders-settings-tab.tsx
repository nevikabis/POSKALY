"use client";

import type { ComponentType } from "react";
import { useAppSettings } from "@/providers/app-settings-provider";
import { useTranslations } from "next-intl";
import { Banknote } from "@/components/icons/i/banknote";
import { BedDouble } from "@/components/icons/i/bed-double";
import { useShell } from "@/components/shell/shell-provider";
import { Building2 } from "@/components/icons/i/building-2";
import { CreditCard } from "@/components/icons/i/credit-card";
import { Gift } from "@/components/icons/i/gift";
import { HandCoins } from "@/components/icons/i/hand-coins";
import { Star } from "@/components/icons/i/star";
import { Tag } from "@/components/icons/i/tag";
import { WalletCards } from "@/components/icons/i/wallet-cards";
import { Repeat } from "@/components/icons/i/repeat";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { Settings } from "@/components/settings/types";
import { FeatureRow } from "@/components/settings/fields/feature-row";
import { SettingList, SettingRow, SettingSwitchItem, SettingUnit } from "@/components/settings/fields/setting-row";
import { NumberInput } from "@/components/ui/number-input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { currencyMinorUnitExponent, formatCurrency } from "@/lib/intl/money";
import {
  CASH_ROUNDING_INCREMENTS,
  CASH_ROUNDING_MODES,
  STORE_CREDIT_EXPIRY_DAYS_BOUNDS,
  TENDER_KINDS,
  applyCashRounding,
  normalizeTenderSettings,
  type CashRoundingMode,
  type TenderKind,
} from "@/lib/settings/sections/tenders";
import { giftCardsSwitchedOn } from "@/lib/settings/sections/gift-cards";
import { hidesTradeIn } from "@/lib/settings/food-service-settings";
import { SettingsTabHeader } from "./settings-tab-header";
import { StickySaveFooter } from "./sticky-save-footer";

/** What the rounding example rounds: an amount that moves under every step. */
const EXAMPLE_AMOUNT = 1234.37;

/**
 * Settings → Payments: the ways a till takes money, cash rounding, deposits
 * and how long store credit from a return stays good. Card, bank and manual
 * are recorded (no gateway in v1); store credit, loyalty points and gift
 * cards are offered once their module is on;
 * "on account" leaves the rest as the customer's due.
 */
export function TendersSettingsTab(props: {
  settings: Settings;
  isSaving: boolean;
  isDirty: boolean;
  updateField: (path: string, value: unknown) => void;
  onSave: () => void | Promise<unknown>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { settings, updateField } = props;
  const tenders = normalizeTenderSettings(settings.tenders);
  // Gift cards switched off (Settings → Gift cards, 2026-10-27): the Gift card payment waits for them.
  const giftCardsOff = Boolean(settings.giftCards) && !giftCardsSwitchedOn(settings.giftCards);
  const currency = settings.general?.defaultCurrency || "USD";
  const decimals = currencyMinorUnitExponent(currency);
  // HC lane B (D-811, HC-01, HC-18): a hotel's Room charge row; a way to pay whose feature is off for the shop is not listed.
  const features = useShell()?.features;
  const hotel = features.includes("hotel.pms");
  // Trade-in is an electronics shop's: a hotel, a pharmacy, a food-service and a hardware shop see it only with the trade-in feature,
  // or while it is on.
  const tradeInShown = features.includes("tradein") || (!hotel && !hidesTradeIn((settings as { businessType?: string }).businessType)) || tenders.enabled.includes("trade_in");

  const bangladesh = useAppSettings().country === "BD";
  const tenderOrder: readonly TenderKind[] = bangladesh ? ["bkash", "nagad", ...TENDER_KINDS.filter((kind) => kind !== "bkash" && kind !== "nagad")] : TENDER_KINDS;
  const kinds: Record<TenderKind, { icon: ComponentType<{ className?: string }>; name: string; note: string }> = {
    cash: {
      icon: Banknote,
      name: tSafe("admin.settings.tenders.cash", "Cash"),
      note: tSafe("admin.settings.tenders.cashDesc", "Works out the change, and is what the drawer is counted in."),
    },
    card: {
      icon: CreditCard,
      name: tSafe("admin.settings.tenders.card", "Card"),
      note: tSafe("admin.settings.tenders.cardDesc", "Taken on your own card reader and recorded here, with an optional reference."),
    },
    bkash: { icon: WalletCards, name: tSafe("pos.tenders.bkash", "bKash"), note: tSafe("cg3Payments.blurb.bkash", "Customers pay from their bKash wallet.") },
    nagad: { icon: WalletCards, name: tSafe("pos.tenders.nagad", "Nagad"), note: tSafe("cg3Payments.blurb.nagad", "Customers pay from their Nagad wallet.") },
    bank: {
      icon: Building2,
      name: tSafe("admin.settings.tenders.bank", "Bank transfer"),
      note: tSafe("admin.settings.tenders.bankDesc", "Recorded with an optional reference."),
    },
    manual: {
      icon: Tag,
      name: tSafe("admin.settings.tenders.manual", "Other"),
      note: tSafe("admin.settings.tenders.manualDesc", "Any other way of paying, with a note."),
    },
    store_credit: {
      icon: WalletCards,
      name: tSafe("admin.settings.tenders.storeCredit", "Store credit"),
      note: tSafe("admin.settings.tenders.storeCreditDesc", "Spends the customer's credit balance."),
    },
    loyalty: {
      icon: Star,
      name: tSafe("admin.settings.tenders.loyalty", "Loyalty points"),
      note: tSafe("admin.settings.tenders.loyaltyDesc", "Pays with points, by the rules of Settings → Loyalty."),
    },
    gift_card: {
      icon: Gift,
      name: tSafe("admin.settings.tenders.giftCard", "Gift card"),
      note: giftCardsOff
        ? tSafe("admin.settings.tenders.giftCardsOff", "Gift cards are switched off in Settings → Gift cards.")
        : tSafe("admin.settings.tenders.giftCardDesc", "Redeems a gift card's balance, in full or in part."),
    },
    trade_in: {
      icon: Repeat,
      name: tSafe("admin.settings.tenders.tradeIn", "Trade-in"),
      note: tSafe("pos.tenders.trade_inDesc", "Apply the value of the item the customer trades in."),
    },
    installment: {
      icon: CalendarClock,
      name: tSafe("admin.settings.tenders.installment", "Installments"),
      note: "",
    },
    // BT port wave 9: a hotel's room charge (offered at the till while a hotel has guests in house; not a switch here).
    room_charge: {
      icon: BedDouble,
      name: tSafe("admin.settings.tenders.roomCharge", "Charge to room"),
      note: "",
    },
    // Catering port: a catering event's advance applied to its final bill (not a switch here).
    catering_advance: {
      icon: BedDouble,
      name: tSafe("admin.settings.tenders.cateringAdvance", "Catering advance"),
      note: "",
    },
    credit: {
      icon: HandCoins,
      name: tSafe("admin.settings.tenders.credit", "On account"),
      note: tSafe("admin.settings.tenders.creditDesc", "Leaves what is unpaid as the customer's due, within their credit limit."),
    },
  };

  const setKind = (kind: TenderKind, on: boolean) => {
    updateField(
      "tenders.enabled",
      // In the till's order, so switching one off and on again is no edit.
      TENDER_KINDS.filter((entry) => (entry === kind ? on : tenders.enabled.includes(entry))),
    );
  };

  const money = (value: number) =>
    formatCurrency(value, currency, undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const example = applyCashRounding(EXAMPLE_AMOUNT, tenders.cashRounding, decimals);
  const modeLabels: Record<CashRoundingMode, string> = {
    nearest: tSafe("admin.settings.tenders.roundNearest", "To the nearest step"),
    up: tSafe("admin.settings.tenders.roundUp", "Always up"),
    down: tSafe("admin.settings.tenders.roundDown", "Always down"),
  };

  return (
    <div className="space-y-4">
      <SettingsTabHeader
        title={tSafe("admin.settings.tenders.title", "Payments")}
        description={tSafe(
          "admin.settings.tenders.description",
          "The ways a POS takes money, how cash is rounded, and whether a sale may be part-paid now and settled later.",
        )}
      />

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("admin.settings.tenders.ways", "Ways to pay")}</CardTitle>
          <CardDescription>
            {tSafe("admin.settings.tenders.waysDesc", "A sale may be split across several of these.")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="@container">
            <div className="bg-border grid gap-px overflow-hidden rounded-lg border @2xl:grid-cols-2 @2xl:[&>*:last-child:nth-child(odd)]:col-span-2">
              {hotel ? (
                <div className="bg-card">
                  <FeatureRow
                    icon={BedDouble}
                    title={tSafe("admin.settings.tenders.roomCharge", "Room charge")}
                    description={tSafe("admin.settings.tenders.roomChargeDesc", "Charges a sale at the POS or a restaurant bill to an in-house guest's folio, found by room or booking number. Online only.")}
                    checked={tenders.roomCharge}
                    onCheckedChange={(next) => updateField("tenders.roomCharge", next)}
                  />
                </div>
              ) : null}
              {tenderOrder.filter((kind) => kind !== "room_charge" && kind !== "catering_advance" && (kind !== "installment" || features.includes("installments")) && (kind !== "trade_in" || tradeInShown)).map((kind) => {
                const on = tenders.enabled.includes(kind);
                return (
                  <div key={kind} className="bg-card">
                    <FeatureRow
                      icon={kinds[kind].icon}
                      title={kinds[kind].name}
                      description={kinds[kind].note}
                      checked={on}
                      // One way to pay stays on: with none, the till could not take a sale.
                      disabled={(on && tenders.enabled.length === 1) || (kind === "gift_card" && giftCardsOff)}
                      onCheckedChange={(next) => setKind(kind, next)}
                    />
                  </div>
                );
              })}
            </div>
          </div>
          {tenders.enabled.length <= 1 ? (
            <p className="text-muted-foreground text-sm">
              {tSafe("admin.settings.tenders.lastOne", "One way to pay has to stay on.")}
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("admin.settings.tenders.rounding", "Cash rounding")}</CardTitle>
          <CardDescription>
            {tSafe(
              "admin.settings.tenders.roundingDesc",
              "Rounds what is paid in cash to coins that exist. The difference is shown on the receipt and booked as rounding.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <SettingList>
            <SettingRow inputId="tenderRoundingStep" label={tSafe("admin.settings.tenders.roundingStep", "Round to")}>
              <Select
                value={String(tenders.cashRounding.increment)}
                onValueChange={(value) => updateField("tenders.cashRounding.increment", Number(value))}
              >
                <SelectTrigger id="tenderRoundingStep" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CASH_ROUNDING_INCREMENTS.map((step) => (
                    <SelectItem key={step} value={String(step)}>
                      {step === 0 ? tSafe("admin.settings.tenders.noRounding", "No rounding") : money(step)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingRow>
            {tenders.cashRounding.increment > 0 ? (
              <SettingRow
                inputId="tenderRoundingMode"
                label={tSafe("admin.settings.tenders.roundingMode", "Direction")}
                hint={tSafe("admin.settings.tenders.roundingExample", "{amount} in cash is paid as {rounded}.", {
                  amount: money(EXAMPLE_AMOUNT),
                  rounded: money(example.rounded),
                })}
              >
                <Select
                  value={tenders.cashRounding.mode}
                  onValueChange={(value) => updateField("tenders.cashRounding.mode", value)}
                >
                  <SelectTrigger id="tenderRoundingMode" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CASH_ROUNDING_MODES.map((mode) => (
                      <SelectItem key={mode} value={mode}>
                        {modeLabels[mode]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </SettingRow>
            ) : null}
          </SettingList>
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <SettingList>
            <SettingSwitchItem
              title={tSafe("admin.settings.tenders.allowDeposits", "Allow deposits")}
              description={tSafe(
                "admin.settings.tenders.allowDepositsDesc",
                "The POS may take part of a sale now and the rest later, for a sale with a customer attached. The goods are set aside, and the sale is complete once it is paid off.",
              )}
              checked={tenders.allowDeposits}
              onCheckedChange={(on) => updateField("tenders.allowDeposits", on)}
            />
          </SettingList>
        </CardContent>
      </Card>

      {/* G16 (loyalty audit): store credit is not points, so its expiry lives here, not on Loyalty. */}
      <Card>
        <CardHeader>
          <CardTitle>{tSafe("admin.settings.tenders.storeCredit", "Store credit")}</CardTitle>
        </CardHeader>
        <CardContent>
          <SettingList>
            <SettingRow
              inputId="tenderStoreCreditExpiry"
              label={tSafe("admin.settings.tenders.storeCreditExpiry", "Store credit from returns expires after")}
              hint={tSafe(
                "admin.settings.tenders.storeCreditExpiryHint",
                "Credit refunded on a POS return stays good to the end of the last day, in the business's time zone. 0 keeps it forever.",
              )}
            >
              <NumberInput
                id="tenderStoreCreditExpiry"
                className="w-24 tabular-nums"
                min={STORE_CREDIT_EXPIRY_DAYS_BOUNDS.min}
                max={STORE_CREDIT_EXPIRY_DAYS_BOUNDS.max}
                step={1}
                value={tenders.storeCreditExpiryDays}
                whenEmpty={0}
                normalize={Math.trunc}
                onValueChange={(next) => updateField("tenders.storeCreditExpiryDays", next ?? 0)}
              />
              <SettingUnit>{tSafe("admin.settings.tenders.days", "days")}</SettingUnit>
            </SettingRow>
          </SettingList>
        </CardContent>
      </Card>

      <StickySaveFooter
        label={tSafe("admin.settings.general.save", "Save changes")}
        isSaving={props.isSaving}
        isDirty={props.isDirty}
        onSave={props.onSave}
      />
    </div>
  );
}

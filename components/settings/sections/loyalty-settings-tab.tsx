"use client";

import { useFormatter, useTranslations } from "next-intl";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Wallet } from "@/components/icons/i/wallet";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { currencyMinorUnitExponent, formatCurrency } from "@/lib/intl/money";
import { pointsEarned, valueOfPoints } from "@/lib/loyalty/loyalty-rules";
import { addMonths } from "@/lib/loyalty/points-expiry-rules";
import { tierColour } from "@/lib/loyalty/tier-view";
import { BadgeColourSelect } from "@/components/customers/customer-badges";
import {
  LOYALTY_BOUNDS,
  LOYALTY_ROUNDING_MODES,
  isBadgeColour,
  normalizeLoyaltySettings,
  type LoyaltyRounding,
  type LoyaltyTier,
} from "@/lib/settings/sections/loyalty";
import { isTenderEnabled } from "@/lib/settings/sections/tenders";
import { SettingsTabHeader } from "./settings-tab-header";
import { StickySaveFooter } from "./sticky-save-footer";

/** What the live example spends and redeems: round numbers that read at a glance. */
const EXAMPLE_SALE = 100;
const EXAMPLE_POINTS = 1000;

/** How far a new tier starts above the highest one. */
const NEW_TIER_STEP = 1000;

/** CRM 2 D6: what switching points expiry on starts at (a year). */
const DEFAULT_EXPIRY_MONTHS = 12;

/**
 * Settings → Loyalty: how a sale earns points, what points pay at the till,
 * when unused points expire (CRM 2 P30–P33), and the tiers a customer climbs
 * by the points they have earned. The till offers points once the Loyalty
 * points payment is on in Settings → Payments.
 */
export function LoyaltySettingsTab(props: {
  settings: Settings;
  isSaving: boolean;
  isDirty: boolean;
  updateField: (path: string, value: unknown) => void;
  onSave: () => void | Promise<unknown>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const { settings, updateField } = props;
  const loyalty = normalizeLoyaltySettings(settings.loyalty);
  const currency = settings.general?.defaultCurrency || "USD";
  const decimals = currencyMinorUnitExponent(currency);
  const tenderOn = isTenderEnabled(settings.tenders, "loyalty");

  // The tiers as typed: the reader drops a nameless row and sorts by
  // threshold, which would move a row while its numbers are being typed. The
  // server cleans and sorts them on save.
  const typedTiers: unknown = settings.loyalty?.tiers;
  const tiers: LoyaltyTier[] = Array.isArray(typedTiers)
    ? (typedTiers as Array<Partial<LoyaltyTier> | null>).map((tier) => ({
        name: typeof tier?.name === "string" ? tier.name : "",
        threshold: typeof tier?.threshold === "number" && Number.isFinite(tier.threshold) ? tier.threshold : 0,
        multiplier: typeof tier?.multiplier === "number" && Number.isFinite(tier.multiplier) ? tier.multiplier : 1,
        // CRM P8: the badge's colour, kept as typed (none: the default tier's of its name, else grey).
        ...(isBadgeColour(tier?.colour) ? { colour: tier.colour } : {}),
      }))
    : loyalty.tiers;

  const setTiers = (next: LoyaltyTier[]) => {
    // Everyone is in some tier: the first one starts at no points.
    updateField(
      "loyalty.tiers",
      next.map((tier, index) => (index === 0 ? { ...tier, threshold: 0 } : tier)),
    );
  };
  const setTier = (index: number, patch: Partial<LoyaltyTier>) => {
    setTiers(tiers.map((tier, at) => (at === index ? { ...tier, ...patch } : tier)));
  };
  const addTier = () => {
    const highest = tiers.reduce((max, tier) => Math.max(max, tier.threshold), 0);
    const threshold = tiers.length === 0 ? 0 : Math.min(LOYALTY_BOUNDS.tierThreshold.max, highest + NEW_TIER_STEP);
    setTiers([...tiers, { name: "", threshold, multiplier: 1 }]);
  };
  const removeTier = (index: number) => setTiers(tiers.filter((_, at) => at !== index));

  const thresholds = tiers.map((tier) => tier.threshold);
  const tierProblem = tiers.some((tier) => !tier.name.trim())
    ? tSafe("admin.settings.loyalty.tierNeedsName", "Each tier needs a name.")
    : new Set(thresholds).size !== thresholds.length
      ? tSafe("admin.settings.loyalty.tierSameThreshold", "Two tiers cannot start at the same number of points.")
      : null;

  const money = (value: number) =>
    formatCurrency(value, currency, undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

  // CRM 2 P30–P31: the start day is the save's own, shown once it is set.
  const expiryOn = loyalty.pointsExpireAfterMonths !== null;
  const expirySince = loyalty.pointsExpirySince ? new Date(loyalty.pointsExpirySince) : null;
  const dateText = (date: Date) => format.dateTime(date, { dateStyle: "medium" });

  const roundingLabels: Record<LoyaltyRounding, string> = {
    floor: tSafe("admin.settings.loyalty.roundingFloor", "Round down"),
    nearest: tSafe("admin.settings.loyalty.roundingNearest", "Round to nearest"),
  };

  return (
    <div className="space-y-4">
      <SettingsTabHeader
        title={tSafe("admin.settings.loyalty.title", "Loyalty")}
        description={tSafe(
          "admin.settings.loyalty.description",
          "How customers earn points on what they buy, what the points pay at the POS, and the tiers they climb as they earn.",
        )}
      />

      <Card>
        <CardContent>
          <SettingList>
            <SettingSwitchItem
              title={tSafe("admin.settings.loyalty.enabled", "Loyalty points")}
              description={
                loyalty.enabled && !tenderOn ? (
                  <span className={SETTING_WARNING}>
                    {tSafe(
                      "admin.settings.loyalty.tenderOff",
                      "Sales earn points, but the POS cannot take them as payment until Loyalty points is switched on in Settings → Payments.",
                    )}
                  </span>
                ) : (
                  tSafe(
                    "admin.settings.loyalty.enabledDesc",
                    "Sales to a customer earn points, which they can spend at the POS.",
                  )
                )
              }
              checked={loyalty.enabled}
              onCheckedChange={(on) => updateField("loyalty.enabled", on)}
            />
          </SettingList>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("admin.settings.loyalty.earning", "Earning and spending")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <SettingList>
            <SettingRow
              inputId="loyaltyEarnPercent"
              label={tSafe("admin.settings.loyalty.earnPercent", "Points back on all products")}
              hint={tSafe(
                "admin.settings.loyalty.earnPercentHint",
                "The share of what the customer pays that comes back as points: after discounts and before tax, and not on the part paid with points or gift cards. A product or a category can give its own % (on its edit page); this is for the rest.",
              )}
            >
              <NumberInput
                id="loyaltyEarnPercent"
                className="w-24 tabular-nums"
                min={LOYALTY_BOUNDS.earnPercent.min}
                max={LOYALTY_BOUNDS.earnPercent.max}
                step="any"
                value={loyalty.earnPercent}
                whenEmpty="keep"
                onValueChange={(next) => {
                  if (next !== undefined) updateField("loyalty.earnPercent", next);
                }}
              />
              <SettingUnit>%</SettingUnit>
            </SettingRow>
            <p className="text-muted-foreground px-1 text-xs" data-testid="loyalty-points-per-unit">
              {tSafe("admin.settings.loyalty.pointsPerUnitNow", "= {points} points for each 1 {currency} spent, at the value of one point below.", {
                points: loyalty.pointsPerUnit,
                currency,
              })}
            </p>
            <SettingRow
              inputId="loyaltyRounding"
              label={tSafe("admin.settings.loyalty.rounding", "Rounding of earned points")}
              hint={tSafe(
                "admin.settings.loyalty.roundingHint",
                "Points are whole; a fraction is rounded down or to the nearest point.",
              )}
            >
              <Select value={loyalty.rounding} onValueChange={(value) => updateField("loyalty.rounding", value)}>
                <SelectTrigger id="loyaltyRounding" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LOYALTY_ROUNDING_MODES.map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {roundingLabels[mode]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingRow>
            <SettingSwitchItem
              title={tSafe("admin.settings.loyalty.earnOnServices", "Services earn points")}
              description={tSafe(
                "admin.settings.loyalty.earnOnServicesDesc",
                "Services earn at the all-products % while this is on. Off, they earn none, unless they or their category give a % of their own. Gift cards never earn.",
              )}
              checked={loyalty.earnOnServices}
              onCheckedChange={(on) => updateField("loyalty.earnOnServices", on)}
            />
            <SettingRow
              inputId="loyaltyValuePerPoint"
              label={tSafe("admin.settings.loyalty.valuePerPoint", "Value of one point")}
              hint={tSafe("admin.settings.loyalty.valuePerPointHint", "What one point pays at the POS.")}
            >
              <NumberInput
                id="loyaltyValuePerPoint"
                className="w-28 tabular-nums"
                min={LOYALTY_BOUNDS.valuePerPoint.min}
                max={LOYALTY_BOUNDS.valuePerPoint.max}
                step="any"
                value={loyalty.valuePerPoint}
                whenEmpty="keep"
                onValueChange={(next) => {
                  if (next !== undefined) updateField("loyalty.valuePerPoint", next);
                }}
              />
              <SettingUnit>{currency}</SettingUnit>
            </SettingRow>
            <SettingRow
              inputId="loyaltyMinRedeem"
              label={tSafe("admin.settings.loyalty.minRedeemPoints", "Fewest points spent at once")}
              hint={tSafe(
                "admin.settings.loyalty.minRedeemPointsHint",
                "A customer spends at least this many points at a time. 0 sets no minimum.",
              )}
            >
              <NumberInput
                id="loyaltyMinRedeem"
                className="w-28 tabular-nums"
                min={LOYALTY_BOUNDS.minRedeemPoints.min}
                max={LOYALTY_BOUNDS.minRedeemPoints.max}
                step={1}
                value={loyalty.minRedeemPoints}
                whenEmpty="keep"
                normalize={Math.trunc}
                onValueChange={(next) => {
                  if (next !== undefined) updateField("loyalty.minRedeemPoints", next);
                }}
              />
              <SettingUnit>{tSafe("admin.settings.loyalty.points", "points")}</SettingUnit>
            </SettingRow>
            <SettingRow
              inputId="loyaltyMaxRedeemPercent"
              label={tSafe("admin.settings.loyalty.maxRedeemPercent", "Largest share of a sale paid in points")}
              hint={tSafe(
                "admin.settings.loyalty.maxRedeemPercentHint",
                "Points pay at most this share of a sale. 100% lets them pay all of it.",
              )}
            >
              <NumberInput
                id="loyaltyMaxRedeemPercent"
                className="w-20 tabular-nums"
                min={LOYALTY_BOUNDS.maxRedeemPercent.min}
                max={LOYALTY_BOUNDS.maxRedeemPercent.max}
                step={1}
                value={loyalty.maxRedeemPercent}
                whenEmpty="keep"
                normalize={Math.trunc}
                onValueChange={(next) => {
                  if (next !== undefined) updateField("loyalty.maxRedeemPercent", next);
                }}
              />
              <SettingUnit>%</SettingUnit>
            </SettingRow>
          </SettingList>
          <p className="text-muted-foreground text-sm" data-testid="loyalty-example">
            {tSafe(
              "admin.settings.loyalty.example",
              "A sale of {amount} earns {earned, plural, one {# point} other {# points}}; {spent, plural, one {# point pays} other {# points pay}} {value}.",
              {
                amount: money(EXAMPLE_SALE),
                earned: pointsEarned(EXAMPLE_SALE, loyalty),
                spent: EXAMPLE_POINTS,
                value: money(valueOfPoints(EXAMPLE_POINTS, loyalty.valuePerPoint, currency)),
              },
            )}
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("admin.settings.loyalty.expiry.title", "Points expiry")}</CardTitle>
          <CardDescription>
            {tSafe(
              "admin.settings.loyalty.expiry.description",
              "A customer who neither earns nor spends points for this long loses them all. Points added or taken off by hand do not reset the clock. Lifetime points and tiers never change.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <SettingList>
            <SettingSwitchItem
              title={tSafe("admin.settings.loyalty.expiry.switch", "Points expire")}
              description={tSafe(
                "admin.settings.loyalty.expiry.switchDesc",
                "Off, points never expire. On, every customer's clock starts on the day you save, so nobody loses points that night.",
              )}
              checked={expiryOn}
              onCheckedChange={(on) =>
                updateField("loyalty.pointsExpireAfterMonths", on ? DEFAULT_EXPIRY_MONTHS : null)
              }
            />
            {expiryOn ? (
              <>
                <SettingRow
                  inputId="loyaltyExpiryMonths"
                  label={tSafe("admin.settings.loyalty.expiry.months", "Expire after")}
                  hint={tSafe(
                    "admin.settings.loyalty.expiry.monthsHint",
                    "Months since the customer last earned or spent points.",
                  )}
                >
                  <NumberInput
                    id="loyaltyExpiryMonths"
                    className="w-20 tabular-nums"
                    min={LOYALTY_BOUNDS.pointsExpireAfterMonths.min}
                    max={LOYALTY_BOUNDS.pointsExpireAfterMonths.max}
                    step={1}
                    value={loyalty.pointsExpireAfterMonths}
                    whenEmpty="keep"
                    normalize={Math.trunc}
                    onValueChange={(next) => {
                      if (next !== undefined) updateField("loyalty.pointsExpireAfterMonths", next);
                    }}
                  />
                  <SettingUnit>{tSafe("admin.settings.loyalty.expiry.monthsUnit", "months")}</SettingUnit>
                </SettingRow>
                <SettingRow
                  inputId="loyaltyExpiryNoticeDays"
                  label={tSafe("admin.settings.loyalty.expiry.noticeDays", "Tell the customer")}
                  hint={tSafe(
                    "admin.settings.loyalty.expiry.noticeDaysHint",
                    "Days before their points expire. The message goes out once Points expiring is switched on in Settings → Notifications → Customers.",
                  )}
                >
                  <NumberInput
                    id="loyaltyExpiryNoticeDays"
                    className="w-20 tabular-nums"
                    min={LOYALTY_BOUNDS.pointsExpiryNoticeDays.min}
                    max={LOYALTY_BOUNDS.pointsExpiryNoticeDays.max}
                    step={1}
                    value={loyalty.pointsExpiryNoticeDays}
                    whenEmpty="keep"
                    normalize={Math.trunc}
                    onValueChange={(next) => {
                      if (next !== undefined) updateField("loyalty.pointsExpiryNoticeDays", next);
                    }}
                  />
                  <SettingUnit>{tSafe("admin.settings.loyalty.expiry.daysUnit", "days before")}</SettingUnit>
                </SettingRow>
              </>
            ) : null}
          </SettingList>
          {expiryOn ? (
            <p className="text-muted-foreground text-sm" data-testid="loyalty-expiry-since">
              {expirySince
                ? tSafe("admin.settings.loyalty.expiry.since", "On since {date}: no customer's points expire before {first}.", {
                    date: dateText(expirySince),
                    first: dateText(addMonths(expirySince, loyalty.pointsExpireAfterMonths ?? DEFAULT_EXPIRY_MONTHS)),
                  })
                : tSafe("admin.settings.loyalty.expiry.startsOnSave", "Every customer's clock starts when you save.")}
            </p>
          ) : null}
          {expiryOn && !loyalty.enabled ? (
            <p className={`text-sm ${SETTING_WARNING}`}>
              {tSafe("admin.settings.loyalty.expiry.loyaltyOff", "Points do not expire while loyalty points are switched off.")}
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("admin.settings.loyalty.tiers", "Tiers")}</CardTitle>
          <CardDescription>
            {tSafe(
              "admin.settings.loyalty.tiersDesc",
              "A customer is in the highest tier whose starting points they have earned in all. A tier's multiplier scales what its members earn (1 = the base rate).",
            )}
          </CardDescription>
          <CardAction>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={tiers.length >= LOYALTY_BOUNDS.tiers}
              onClick={addTier}
            >
              <Plus className="h-4 w-4" />
              {tSafe("admin.settings.loyalty.addTier", "Add tier")}
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="space-y-3">
          {tiers.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {tSafe("admin.settings.loyalty.noTiers", "No tiers: every customer earns at the base rate.")}
            </p>
          ) : (
            <div className="@container">
              <div className="divide-y rounded-lg border">
                <div className="text-muted-foreground hidden gap-3 px-3 py-2 text-xs font-medium @lg:grid @lg:grid-cols-[minmax(0,1fr)_8.5rem_9rem_6rem_2.25rem]">
                  <span>{tSafe("admin.settings.loyalty.tierName", "Name")}</span>
                  <span>{tSafe("admin.settings.loyalty.tierColour", "Colour")}</span>
                  <span>{tSafe("admin.settings.loyalty.tierThreshold", "From (lifetime points)")}</span>
                  <span>{tSafe("admin.settings.loyalty.tierMultiplier", "Multiplier")}</span>
                  <span className="sr-only">{tSafe("admin.settings.loyalty.removeTier", "Remove tier")}</span>
                </div>
                {tiers.map((tier, index) => (
                  <div
                    key={index}
                    className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.25rem] items-end gap-3 p-3 @lg:grid-cols-[minmax(0,1fr)_8.5rem_9rem_6rem_2.25rem] @lg:items-center"
                  >
                    <label className="col-span-3 space-y-1 @lg:col-span-1">
                      <span className="text-muted-foreground block text-xs @lg:sr-only">
                        {tSafe("admin.settings.loyalty.tierName", "Name")}
                      </span>
                      <Input
                        value={tier.name}
                        maxLength={LOYALTY_BOUNDS.tierName}
                        placeholder={tSafe("admin.settings.loyalty.tierNamePlaceholder", "e.g. Gold")}
                        onChange={(event) => setTier(index, { name: event.target.value })}
                      />
                    </label>
                    <div className="col-span-3 min-w-0 space-y-1 @lg:col-span-1">
                      <span className="text-muted-foreground block text-xs @lg:sr-only" aria-hidden>
                        {tSafe("admin.settings.loyalty.tierColour", "Colour")}
                      </span>
                      <BadgeColourSelect
                        value={tierColour(tier)}
                        onChange={(colour) => setTier(index, { colour })}
                        label={tSafe("admin.settings.loyalty.tierColourOf", "Colour of {name}", {
                          name: tier.name.trim() || tSafe("admin.settings.loyalty.tierName", "Name"),
                        })}
                      />
                    </div>
                    <label className="min-w-0 space-y-1">
                      <span className="text-muted-foreground block text-xs @lg:sr-only">
                        {tSafe("admin.settings.loyalty.tierThreshold", "From (lifetime points)")}
                      </span>
                      <NumberInput
                        className="w-full tabular-nums"
                        min={LOYALTY_BOUNDS.tierThreshold.min}
                        max={LOYALTY_BOUNDS.tierThreshold.max}
                        step={1}
                        value={index === 0 ? 0 : tier.threshold}
                        disabled={index === 0}
                        whenEmpty="keep"
                        normalize={Math.trunc}
                        onValueChange={(next) => {
                          if (next !== undefined) setTier(index, { threshold: next });
                        }}
                      />
                    </label>
                    <label className="min-w-0 space-y-1">
                      <span className="text-muted-foreground block text-xs @lg:sr-only">
                        {tSafe("admin.settings.loyalty.tierMultiplier", "Multiplier")}
                      </span>
                      <NumberInput
                        className="w-full tabular-nums"
                        min={LOYALTY_BOUNDS.tierMultiplier.min}
                        max={LOYALTY_BOUNDS.tierMultiplier.max}
                        step="any"
                        value={tier.multiplier}
                        whenEmpty="keep"
                        onValueChange={(next) => {
                          if (next !== undefined) setTier(index, { multiplier: next });
                        }}
                      />
                    </label>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="text-muted-foreground hover:text-destructive"
                      aria-label={tSafe("admin.settings.loyalty.removeTierNamed", "Remove {name}", {
                        name: tier.name.trim() || tSafe("admin.settings.loyalty.removeTier", "Remove tier"),
                      })}
                      onClick={() => removeTier(index)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}
          <p className="text-muted-foreground text-sm">
            {tSafe(
              "admin.settings.loyalty.tiersHint",
              "The first tier starts at 0 points, so every customer is in one. At most {max} tiers.",
              { max: LOYALTY_BOUNDS.tiers },
            )}
          </p>
          <p className="text-muted-foreground text-sm">
            {tSafe(
              "admin.settings.loyalty.tierColourHint",
              "Each tier's badge shows in its colour on the customer list, the customer's page and the POS.",
            )}
          </p>
          {tierProblem ? <p className={`text-sm ${SETTING_WARNING}`}>{tierProblem}</p> : null}
        </CardContent>
      </Card>

      <p className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="inline-flex items-center gap-1">
          <Wallet className="h-3.5 w-3.5" />
          {tSafe(
            "admin.settings.loyalty.seeTenders",
            "The POS offers points as payment once Loyalty points is switched on in Settings → Payments.",
          )}
        </span>
      </p>

      <StickySaveFooter
        label={tSafe("admin.settings.general.save", "Save changes")}
        isSaving={props.isSaving}
        isDirty={props.isDirty}
        disabled={tierProblem ? true : undefined}
        onSave={props.onSave}
      />
    </div>
  );
}

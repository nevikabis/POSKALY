"use client";

import { IconTile } from "@/components/common/icon-tile";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import { useLocale, useTranslations } from "next-intl";
import { Store } from "@/components/icons/i/store";
import { Globe } from "@/components/icons/i/globe";
import { Languages } from "@/components/icons/i/languages";
import { CalendarRange } from "@/components/icons/i/calendar-range";
import { Star } from "@/components/icons/i/star";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { SearchableSelect } from "@/components/ui/searchable-select";
import type { Settings } from "@/components/settings/types";
import type { SettingsFieldErrors } from "@/components/settings/use-settings";
import { SettingsTabHeader } from "./settings-tab-header";
import { StickySaveFooter } from "./sticky-save-footer";
import {
  LANGUAGE_OPTIONS,
  MONTH_OPTIONS,
  storeCurrencyOptions,
  timeZoneOptions,
} from "@/components/settings/general/constants";
import { StorePhoneField } from "@/components/settings/general/store-phone-field";
import { isValidLocale } from "@/config/i18n.config";
import {
  MAX_STORE_ADDRESS_LENGTH,
  MAX_STORE_DESCRIPTION_LENGTH,
} from "@/lib/settings/sections/general";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/** "2026-09" as "September 2026" in the viewer's language. */
function monthLabel(month: string, locale: string): string {
  const [year, index] = month.split("-").map(Number);
  if (!year || !index) return month;
  try {
    return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(
      new Date(Date.UTC(year, index - 1, 1)),
    );
  } catch {
    return month;
  }
}

/**
 * Settings → General: the business's identity, its one currency and time
 * zone, the financial year, whether catalogue prices include tax, and the
 * languages the dashboard is served in.
 */
export function GeneralSettingsTab(props: {
  settings: Settings;
  isSaving: boolean;
  isDirty: boolean;
  /** Why the last save was refused, by dot-path ("general.storeEmail"). */
  errors?: SettingsFieldErrors;
  updateNestedField: (path: string, value: unknown) => void;
  onSave: () => Promise<boolean> | boolean;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const pathname = usePathname();

  const general = props.settings.general;
  const defaultLanguage = general.defaultLanguage || "en";
  const storeCurrency = general.defaultCurrency || "USD";
  const timezone = general.timezone || "UTC";
  const fiscalMonth = general.fiscalYearStart?.month ?? 1;
  const fiscalDay = general.fiscalYearStart?.day ?? 1;
  // What the books have fixed: shown locked, with the reason, rather than
  // left for a save to refuse (assertBooksSettingsChange).
  const locks = props.settings._meta?.booksLocks ?? {};
  const closedThrough = locks.timezone ? monthLabel(locks.timezone.closedThrough, locale) : "";

  // A code with no translation is dropped here, so it can be neither ticked
  // nor picked as the default.
  const supportedLanguages = Array.from(
    new Set([
      ...(general.supportedLanguages?.length ? general.supportedLanguages : ["en"]),
      defaultLanguage,
    ]),
  ).filter(isValidLocale);

  const handleDefaultLanguageChange = (code: string) => {
    if (!isValidLocale(code)) return;
    if (!supportedLanguages.includes(code)) {
      props.updateNestedField("general.supportedLanguages", [...supportedLanguages, code]);
    }
    props.updateNestedField("general.defaultLanguage", code);
  };

  const handleToggleLanguage = (code: string, checked: boolean) => {
    const next = checked
      ? Array.from(new Set([...supportedLanguages, code]))
      : supportedLanguages.filter((v) => v !== code);
    if (next.length === 0) return;

    props.updateNestedField("general.supportedLanguages", next);
    if (!next.includes(defaultLanguage)) {
      props.updateNestedField("general.defaultLanguage", next[0]);
    }
  };

  const handleSave = async () => {
    const didSave = await props.onSave();
    if (!didSave || !pathname) return;

    // A new default language takes the page with it.
    const nextLocale = general.defaultLanguage || "en";
    const currentLocale = pathname.split("/").filter(Boolean)[0];

    if (!isValidLocale(nextLocale) || currentLocale === nextLocale) {
      return;
    }
    const currentPrefix = `/${currentLocale}`;
    const nextPathname = pathname.startsWith(currentPrefix)
      ? pathname.replace(currentPrefix, `/${nextLocale}`)
      : `/${nextLocale}${pathname.startsWith("/") ? pathname : `/${pathname}`}`;

    router.push(nextPathname);
  };

  // The server's reason under the field it names, until the field is edited.
  const errorText = (id: string, path: string) => {
    const message = props.errors?.[path];
    return message ? (
      <p id={`${id}-error`} className="text-destructive text-xs">
        {message}
      </p>
    ) : null;
  };

  const field = (
    id: string,
    label: string,
    path: string,
    value: string | undefined,
    extra: Partial<React.ComponentProps<typeof Input>> = {},
    required = false,
  ) => {
    const invalid = Boolean(props.errors?.[path]);
    return (
      <div className="space-y-2">
        {/* The API refuses a save without it (lib/settings/sections/general.ts); the kit's red star replaces the hand-drawn one. */}
        <Label htmlFor={id} required={required}>
          {label}
        </Label>
        <Input
          id={id}
          value={value || ""}
          onChange={(e) => props.updateNestedField(path, e.target.value)}
          aria-required={required || undefined}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${id}-error` : undefined}
          {...extra}
        />
        {errorText(id, path)}
      </div>
    );
  };

  return (
    <div className="relative">
      <div className="space-y-6">
        <SettingsTabHeader
          title={t("admin.settings.general.title")}
          description={t("admin.settings.general.description")}
        />

        {/* Section 1 -- Business information */}
        <div className="rounded-card border border-border-strong bg-card text-card-foreground">
          <div data-head-band="" className="flex items-center gap-3 rounded-t-card border-b border-border bg-subtle px-4 py-2.5">
            <IconTile icon={<Store />} size="sm" />
            <div>
              <h3 className="text-title-3 text-ink">
                {t("admin.settings.general.storeInfoTitle")}
              </h3>
              <p className="text-small text-ink-3">
                {t("admin.settings.general.storeInfoDescription")}
              </p>
            </div>
          </div>
          <div className="space-y-4 p-4">
            <div className="grid gap-4 md:grid-cols-3">
              {field("storeName", t("admin.settings.general.storeName"), "general.storeName", general.storeName, {}, true)}
              {field("storeEmail", t("admin.settings.general.storeEmail"), "general.storeEmail", general.storeEmail, { type: "email" }, true)}
              <StorePhoneField
                value={general.storePhone}
                defaultCountry={props.settings.sms?.defaultCountry}
                label={t("admin.settings.general.phone")}
                error={props.errors?.["general.storePhone"]}
                onChange={(value) => props.updateNestedField("general.storePhone", value)}
              />
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="storeDescription">{t("admin.settings.general.storeDescription")}</Label>
              <Textarea
                id="storeDescription"
                value={general.storeDescription || ""}
                onChange={(e) => props.updateNestedField("general.storeDescription", e.target.value)}
                rows={3}
                maxLength={MAX_STORE_DESCRIPTION_LENGTH}
              />
              {errorText("storeDescription", "general.storeDescription")}
            </div>
            <div className="space-y-2">
              <Label htmlFor="storeAddress">{t("admin.settings.general.address")}</Label>
              <Textarea
                id="storeAddress"
                value={general.storeAddress || ""}
                onChange={(e) => props.updateNestedField("general.storeAddress", e.target.value)}
                rows={3}
                maxLength={MAX_STORE_ADDRESS_LENGTH}
              />
              {errorText("storeAddress", "general.storeAddress")}
            </div>
            </div>
          </div>
        </div>

        {/* Section 2 -- Language, currency, time zone */}
        <div className="rounded-card border border-border-strong bg-card text-card-foreground">
          <div data-head-band="" className="flex items-center gap-3 rounded-t-card border-b border-border bg-subtle px-4 py-2.5">
            <IconTile icon={<Globe />} size="sm" />
            <div>
              <h3 className="text-title-3 text-ink">
                {t("admin.settings.general.languageCurrencyTitle")}
              </h3>
              <p className="text-small text-ink-3">
                {t("admin.settings.general.languageCurrencyDescription")}
              </p>
            </div>
          </div>
          <div className="p-4">
            <div className="grid gap-4 md:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="defaultLanguage">{t("admin.settings.general.defaultLanguage")}</Label>
                <SearchableSelect
                  id="defaultLanguage"
                  value={defaultLanguage}
                  onValueChange={handleDefaultLanguageChange}
                  options={LANGUAGE_OPTIONS.map((language) => ({
                    value: language.code,
                    label: language.name,
                    keywords: language.englishName,
                  }))}
                  searchPlaceholder={t("admin.settings.general.searchLanguage")}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="defaultCurrency">{t("admin.settings.general.defaultCurrency")}</Label>
                <SearchableSelect
                  id="defaultCurrency"
                  value={storeCurrency}
                  onValueChange={(v) => props.updateNestedField("general.defaultCurrency", v)}
                  options={storeCurrencyOptions(storeCurrency, locale)}
                  searchPlaceholder={t("admin.settings.general.searchCurrency")}
                  disabled={Boolean(locks.currency)}
                />
                {errorText("defaultCurrency", "general.defaultCurrency")}
                <p className="text-small text-ink-3">
                  {locks.currency
                    ? tSafe("admin.settings.general.currencyLocked",
                        "The books already hold journals in {currency}, so the currency can no longer change.",
                        { currency: locks.currency.currency },
                      )
                    : tSafe("admin.settings.general.storeCurrencyHint",
                        "Every price, sale and journal entry is in this currency. Changing it relabels amounts; it does not convert them.",
                      )}
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="timezone">{tSafe("admin.settings.general.timezone", "Time zone")}</Label>
                <SearchableSelect
                  id="timezone"
                  value={timezone}
                  onValueChange={(v) => props.updateNestedField("general.timezone", v)}
                  options={timeZoneOptions(timezone)}
                  searchPlaceholder={tSafe("admin.settings.general.searchTimezone", "Search time zones")}
                  disabled={Boolean(locks.timezone)}
                />
                {errorText("timezone", "general.timezone")}
                <p className="text-small text-ink-3">
                  {locks.timezone
                    ? tSafe("admin.settings.general.timezoneLocked",
                        "The books are closed through {month} in {timezone} time, so the time zone can no longer change.",
                        { month: closedThrough, timezone: locks.timezone.timezone },
                      )
                    : tSafe("admin.settings.general.timezoneHint",
                        "Reports, receipts and the register's day roll over in this zone.",
                      )}
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Section 3 -- Financial year and tax */}
        <div className="rounded-card border border-border-strong bg-card text-card-foreground">
          <div data-head-band="" className="flex items-center gap-3 rounded-t-card border-b border-border bg-subtle px-4 py-2.5">
            <IconTile icon={<CalendarRange />} size="sm" />
            <div>
              <h3 className="text-title-3 text-ink">
                {tSafe("admin.settings.general.fiscalTitle", "Financial year and tax")}
              </h3>
              <p className="text-small text-ink-3">
                {tSafe("admin.settings.general.fiscalDescription",
                  "When your financial year starts, and whether the prices you enter include tax.",
                )}
              </p>
            </div>
          </div>
          <div className="space-y-4 p-4">
            <div className="grid gap-4 md:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="fiscalYearStartMonth">
                  {tSafe("admin.settings.general.fiscalYearStartMonth", "Financial year starts in")}
                </Label>
                <SearchableSelect
                  id="fiscalYearStartMonth"
                  value={String(fiscalMonth)}
                  onValueChange={(v) =>
                    props.updateNestedField("general.fiscalYearStart", {
                      month: Number(v),
                      day: fiscalDay,
                    })
                  }
                  options={MONTH_OPTIONS(locale)}
                  searchPlaceholder={tSafe("admin.settings.general.searchMonth", "Search months")}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="fiscalYearStartDay">
                  {tSafe("admin.settings.general.fiscalYearStartDay", "On day")}
                </Label>
                <NumberInput
                  id="fiscalYearStartDay"
                  min={1}
                  max={31}
                  step={1}
                  value={fiscalDay}
                  whenEmpty="keep"
                  normalize={Math.trunc}
                  onValueChange={(next) => {
                    if (next !== undefined) {
                      props.updateNestedField("general.fiscalYearStart", {
                        month: fiscalMonth,
                        day: next,
                      });
                    }
                  }}
                />
              </div>
            </div>
            {errorText("fiscalYearStart", "general.fiscalYearStart")}
            <div className="flex items-center justify-between gap-4 rounded-lg border p-4">
              <div className="space-y-1">
                <h4 className="text-sm font-medium">
                  {tSafe("admin.settings.general.pricesIncludeTax", "Prices include tax")}
                </h4>
                <p className="text-sm text-muted-foreground">
                  {tSafe("admin.settings.general.pricesIncludeTaxHint",
                    "On: the price you type on a product is what the customer pays, and the tax is taken out of it. Off: tax is added at the POS.",
                  )}
                </p>
              </div>
              <Switch
                checked={Boolean(general.pricesIncludeTax)}
                onCheckedChange={(v) => props.updateNestedField("general.pricesIncludeTax", v)}
                aria-label={tSafe("admin.settings.general.pricesIncludeTax", "Prices include tax")}
              />
            </div>
            {errorText("pricesIncludeTax", "general.pricesIncludeTax")}
          </div>
        </div>

        {/* Section 4 -- Supported Languages */}
        <div className="rounded-card border border-border-strong bg-card text-card-foreground">
          <div data-head-band="" className="flex items-center gap-3 rounded-t-card border-b border-border bg-subtle px-4 py-2.5">
            <IconTile icon={<Languages />} size="sm" />
            <div>
              <h3 className="text-title-3 text-ink">
                {t("admin.settings.general.supportedLanguages")}
              </h3>
              <p className="text-small text-ink-3">
                {t("admin.settings.general.supportedLanguagesDesc")}
              </p>
            </div>
          </div>
          <div className="p-4">
            <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-3">
              {LANGUAGE_OPTIONS.map((l) => {
                const isDefault = l.code === defaultLanguage;
                const isChecked = supportedLanguages.includes(l.code);
                return (
                  <div
                    key={l.code}
                    className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-sm transition-colors hover:bg-muted/50 ${
                      isChecked ? "border-primary/30 bg-primary/5" : "border-border"
                    }`}
                  >
                    <label
                      htmlFor={`supported-language-${l.code}`}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2"
                    >
                      <Checkbox
                        id={`supported-language-${l.code}`}
                        checked={isChecked}
                        onCheckedChange={(v) => handleToggleLanguage(l.code, Boolean(v))}
                      />
                      <span className="font-medium truncate">{l.name}</span>
                    </label>
                    {isDefault ? (
                      <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                        {t("admin.settings.general.defaultBadge")}
                      </Badge>
                    ) : (
                      // Icon only: a text button took the row's width in the
                      // longer languages and cut every language name to two
                      // letters ("Setha njengokuzenzakalelayo" in Zulu).
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-6 shrink-0 text-muted-foreground hover:text-action-ink"
                        title={t("admin.settings.general.setDefault")}
                        aria-label={`${t("admin.settings.general.setDefault")}: ${l.name}`}
                        onClick={() => handleDefaultLanguageChange(l.code)}
                      >
                        <Star className="size-3.5" />
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
            {errorText("supportedLanguages", "general.supportedLanguages")}
          </div>
        </div>
      </div>

      <StickySaveFooter
        label={t("admin.settings.general.save")}
        isSaving={props.isSaving}
        isDirty={props.isDirty}
        onSave={handleSave}
      />
    </div>
  );
}

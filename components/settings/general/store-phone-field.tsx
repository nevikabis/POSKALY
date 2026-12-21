"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  getCountryCallingCode,
  isSupportedCountry,
  parsePhoneNumberFromString,
  type CountryCode,
} from "libphonenumber-js/min";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { countryName, countryOptions } from "@/lib/parties/countries";
import { formatPartyPhone } from "@/lib/parties/contact";
import { normalizePhoneNumber } from "@/lib/sms/phone";
import { MAX_STORE_PHONE_LENGTH } from "@/lib/settings/sections/general";

/** The country and the national digits a stored phone opens the field with. */
function splitStored(value: string, fallbackCountry: string): { country: string; text: string } {
  const parsed = value.startsWith("+") ? parsePhoneNumberFromString(value) : undefined;
  if (parsed?.isValid() && parsed.country) return { country: parsed.country, text: parsed.formatNational() };
  return { country: fallbackCountry, text: value };
}

/**
 * The business's phone, picked as a country and typed the national way, and
 * handed to the form in E.164 ("+8801711223344"): the API keeps every phone
 * in that form (lib/settings/sections/general.ts). A number typed with its
 * code ("+91 98765 43210") moves the country to match. One that does not
 * parse is passed on as typed, so the server's reason shows under the field;
 * a number saved before this, without a code, is kept until it is edited.
 */
export function StorePhoneField(props: {
  value: string | undefined;
  /** Settings → SMS's default country, when the viewer reads it. */
  defaultCountry?: string;
  label: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  const locale = useLocale();
  const tSafe = useFallbackTranslator(useTranslations());
  const stored = props.value ?? "";
  const fallbackCountry =
    props.defaultCountry && isSupportedCountry(props.defaultCountry) ? props.defaultCountry : "";

  const [{ country, text }, setState] = useState(() => splitStored(stored, fallbackCountry));
  // What this field last handed up: a value that differs came from elsewhere
  // (a reload after a conflict), and the field starts again from it.
  const emitted = useRef(stored);
  useEffect(() => {
    if (stored !== emitted.current) {
      emitted.current = stored;
      setState(splitStored(stored, fallbackCountry));
    }
  }, [stored, fallbackCountry]);

  const options = useMemo(
    () =>
      countryOptions(locale)
        .filter((option) => isSupportedCountry(option.value))
        .map((option) => {
          const code = `+${getCountryCallingCode(option.value as CountryCode)}`;
          return { value: option.value, label: `${option.label} (${code})`, keywords: `${option.value} ${code}` };
        }),
    [locale],
  );

  const apply = (nextCountry: string, nextText: string) => {
    const e164 = normalizePhoneNumber(nextText, { country: nextCountry || undefined });
    // "+91…" typed under Bangladesh is an Indian number: the picker follows
    // it. A code several countries share (+44: GB, GG, IM, JE) keeps the one
    // picked, rather than the first the metadata names.
    const parsed = e164 ? parsePhoneNumberFromString(e164) : undefined;
    const sameCode =
      Boolean(parsed && nextCountry) &&
      getCountryCallingCode(nextCountry as CountryCode) === parsed!.countryCallingCode;
    setState({ country: sameCode ? nextCountry : (parsed?.country ?? nextCountry), text: nextText });
    const next = e164 ?? nextText.trim();
    emitted.current = next;
    props.onChange(next);
  };

  const e164 = normalizePhoneNumber(text, { country: country || undefined });
  const legacy = Boolean(text.trim()) && text.trim() === stored.trim() && !stored.startsWith("+");
  let hint: string | null = null;
  let warn = false;
  if (e164) {
    hint = tSafe("admin.settings.general.phoneSavedAs", "Saved as {phone}", { phone: formatPartyPhone(e164) });
  } else if (text.trim()) {
    warn = true;
    hint = legacy
      ? tSafe("admin.settings.general.phoneLegacy",
          "Saved without a country code. Choose the country and type the number again.",
        )
      : country
        ? tSafe("admin.settings.general.phoneInvalid", "Not a valid number for {country}.", {
            country: countryName(country, locale),
          })
        : tSafe("admin.settings.general.phoneNeedsCountry",
            "Choose the country, or type the number with its country code (+880…).",
          );
  }

  const invalid = Boolean(props.error);
  return (
    <div className="space-y-2">
      <Label htmlFor="storePhone">{props.label}</Label>
      <div className="flex gap-2">
        <SearchableSelect
          id="storePhoneCountry"
          ariaLabel={tSafe("admin.settings.general.phoneCountry", "Country code")}
          className="w-32 min-w-24 shrink-0"
          contentClassName="w-72"
          value={country}
          onValueChange={(next) => apply(next, text)}
          options={options}
          placeholder={tSafe("admin.settings.general.phoneCodePlaceholder", "Code")}
          renderValue={(option) => `${option.value} +${getCountryCallingCode(option.value as CountryCode)}`}
          searchPlaceholder={tSafe("admin.settings.general.searchCountry", "Search countries")}
        />
        <Input
          id="storePhone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          value={text}
          maxLength={MAX_STORE_PHONE_LENGTH}
          onChange={(event) => apply(country, event.target.value)}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? "storePhone-error" : hint ? "storePhone-hint" : undefined}
        />
      </div>
      {props.error ? (
        <p id="storePhone-error" className="text-destructive text-xs">
          {props.error}
        </p>
      ) : hint ? (
        <p id="storePhone-hint" className={warn ? "text-xs text-status-warning-ink" : "text-xs text-muted-foreground"}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

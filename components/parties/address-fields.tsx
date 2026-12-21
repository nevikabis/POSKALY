"use client";

import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { countryOptions } from "@/lib/parties/countries";

export interface AddressValue {
  street: string;
  apartment: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

export const EMPTY_ADDRESS: AddressValue = {
  street: "",
  apartment: "",
  city: "",
  state: "",
  postalCode: "",
  country: "",
};

/** A stored address as the form's text fields. */
export function addressValueOf(address: Partial<AddressValue> | null | undefined): AddressValue {
  return { ...EMPTY_ADDRESS, ...Object.fromEntries(Object.entries(address ?? {}).map(([key, value]) => [key, value ?? ""])) };
}

/** What the form sends: null when every field is empty (no address). */
export function addressBody(value: AddressValue): AddressValue | null {
  const trimmed = Object.fromEntries(Object.entries(value).map(([key, text]) => [key, text.trim()])) as unknown as AddressValue;
  return Object.values(trimmed).some(Boolean) ? trimmed : null;
}

/**
 * A party's address: street, apartment, city, state, postcode and a country
 * picked by name in the reader's language (stored as its code).
 */
export function AddressFields({
  value,
  onChange,
  disabled,
  idPrefix,
}: {
  value: AddressValue;
  onChange: (next: AddressValue) => void;
  disabled?: boolean;
  idPrefix: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const countries = useMemo(() => countryOptions(locale), [locale]);
  const set = (key: keyof AddressValue) => (event: { target: { value: string } }) =>
    onChange({ ...value, [key]: event.target.value });

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-2 sm:col-span-2">
        <Label htmlFor={`${idPrefix}-street`}>{tSafe("parties.address.street", "Street address")}</Label>
        <Input id={`${idPrefix}-street`} value={value.street} maxLength={200} disabled={disabled} onChange={set("street")} />
      </div>
      <div className="space-y-2 sm:col-span-2">
        <Label htmlFor={`${idPrefix}-apartment`}>{tSafe("parties.address.apartment", "Apartment, floor, suite")}</Label>
        <Input id={`${idPrefix}-apartment`} value={value.apartment} maxLength={200} disabled={disabled} onChange={set("apartment")} />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-city`}>{tSafe("parties.address.city", "City")}</Label>
        <Input id={`${idPrefix}-city`} value={value.city} maxLength={100} disabled={disabled} onChange={set("city")} />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-state`}>{tSafe("parties.address.state", "State or district")}</Label>
        <Input id={`${idPrefix}-state`} value={value.state} maxLength={100} disabled={disabled} onChange={set("state")} />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-postal`}>{tSafe("parties.address.postalCode", "Postcode")}</Label>
        <Input id={`${idPrefix}-postal`} value={value.postalCode} maxLength={20} disabled={disabled} onChange={set("postalCode")} />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-country`}>{tSafe("parties.address.country", "Country")}</Label>
        <SearchableSelect
          id={`${idPrefix}-country`}
          options={[{ value: "", label: tSafe("parties.address.noCountry", "No country") }, ...countries]}
          value={value.country}
          onValueChange={(country) => onChange({ ...value, country })}
          placeholder={tSafe("parties.address.pickCountry", "Pick a country")}
          searchPlaceholder={tSafe("parties.address.searchCountry", "Search countries…")}
          emptyText={tSafe("parties.address.noCountryFound", "No country found")}
          disabled={disabled}
          className="w-full"
        />
      </div>
    </div>
  );
}

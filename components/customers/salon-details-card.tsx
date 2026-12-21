"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { listStaff } from "@/components/appointments/appointments-client";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { CustomerDetail } from "@/lib/customers/customer-types";

const NO_STAFF = "none";

/** The salon card as the form holds it ("" for not said). */
export interface SalonValue {
  allergies: string;
  hairType: string;
  skinType: string;
  preferredStaffId: string;
  serviceNotes: string;
}

export function salonValueOf(customer: CustomerDetail | null): SalonValue {
  const profile = customer?.profile ?? null;
  return {
    allergies: profile?.allergies ?? "",
    hairType: profile?.hairType ?? "",
    skinType: profile?.skinType ?? "",
    preferredStaffId: profile?.preferredStaffId ?? "",
    serviceNotes: profile?.serviceNotes ?? "",
  };
}

/** The body's `profile`: every key, null for a blank (the server stores null when nothing is left). */
export function salonBody(value: SalonValue) {
  const or = (text: string) => text.trim() || null;
  return {
    allergies: or(value.allergies),
    hairType: or(value.hairType),
    skinType: or(value.skinType),
    preferredStaffId: value.preferredStaffId || null,
    serviceNotes: or(value.serviceNotes),
  };
}

/** True when nothing is written on the card. */
export const salonEmpty = (value: SalonValue) => Object.values(salonBody(value)).every((entry) => entry === null);

/**
 * The form's "Salon details" (a business with the appointments module): allergies (the page's header shows
 * "Allergy" while they are written), hair and skin type, the stylist they ask for (the people the appointments book; the
 * customer's own pick stays listed when that read fails) and service notes.
 */
export function SalonDetailsCard({
  value,
  onChange,
  disabled,
  currentStaffName,
}: {
  value: SalonValue;
  onChange: (value: SalonValue) => void;
  disabled: boolean;
  /** The saved preferred stylist's name, so the pick reads while the people load (or when they cannot be read). */
  currentStaffName: string | null;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [people, setPeople] = useState<Array<{ id: string; name: string }>>([]);

  useEffect(() => {
    let live = true;
    listStaff()
      .then(({ items }) => {
        if (live) setPeople(items.filter((person) => person.isBookable).map((person) => ({ id: person.employeeId, name: person.name })));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const options = value.preferredStaffId && !people.some((person) => person.id === value.preferredStaffId) ? [{ id: value.preferredStaffId, name: currentStaffName ?? value.preferredStaffId }, ...people] : people;
  const set = <K extends keyof SalonValue>(key: K, next: SalonValue[K]) => onChange({ ...value, [key]: next });

  return (
    <Card data-testid="customer-salon-details">
      <CardHeader>
        <CardTitle>{tSafe("customers.salon.title", "Salon details")}</CardTitle>
        <CardDescription>{tSafe("customers.salon.hint", "What the stylist should know before every visit. Allergies show as a badge on the customer's page.")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="customer-salon-allergies">{tSafe("customers.salon.allergies", "Allergies")}</Label>
          <Input
            id="customer-salon-allergies"
            value={value.allergies}
            maxLength={500}
            disabled={disabled}
            placeholder={tSafe("customers.salon.allergiesPlaceholder", "e.g. PPD hair dye, latex")}
            onChange={(event) => set("allergies", event.target.value)}
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="customer-salon-hair">{tSafe("customers.salon.hairType", "Hair type")}</Label>
            <Input id="customer-salon-hair" value={value.hairType} maxLength={80} disabled={disabled} onChange={(event) => set("hairType", event.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="customer-salon-skin">{tSafe("customers.salon.skinType", "Skin type")}</Label>
            <Input id="customer-salon-skin" value={value.skinType} maxLength={80} disabled={disabled} onChange={(event) => set("skinType", event.target.value)} />
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor="customer-salon-staff">{tSafe("customers.salon.preferredStaff", "Preferred stylist")}</Label>
          <Select value={value.preferredStaffId || NO_STAFF} disabled={disabled} onValueChange={(next) => set("preferredStaffId", next === NO_STAFF ? "" : next)}>
            <SelectTrigger id="customer-salon-staff">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_STAFF}>{tSafe("customers.salon.noPreference", "No preference")}</SelectItem>
              {options.map((person) => (
                <SelectItem key={person.id} value={person.id}>
                  {person.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="customer-salon-notes">{tSafe("customers.salon.serviceNotes", "Service notes")}</Label>
          <Textarea
            id="customer-salon-notes"
            value={value.serviceNotes}
            rows={3}
            maxLength={2000}
            disabled={disabled}
            placeholder={tSafe("customers.salon.serviceNotesPlaceholder", "Colour formula, what they liked, what to avoid")}
            onChange={(event) => set("serviceNotes", event.target.value)}
          />
        </div>
      </CardContent>
    </Card>
  );
}

"use client";

import { useTranslations } from "next-intl";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { BLOOD_GROUPS, birthYearForAge, FIRST_BIRTH_YEAR, PATIENT_PROFILE_MAX, PATIENT_SEXES, patientAge } from "@/lib/customers/patient-profile";
import type { CustomerDetail } from "@/lib/customers/customer-types";

const NOT_SAID = "none";

/** CLN-C (D-943): the patient card as the form holds it ("" for not said). */
export interface PatientValue {
  /** `YYYY-MM-DD`, or `YYYY` when an age was typed in place of the day. */
  dateOfBirth: string;
  sex: string;
  bloodGroup: string;
  allergies: string;
  conditions: string;
  emergencyName: string;
  emergencyPhone: string;
}

export function patientValueOf(customer: CustomerDetail | null): PatientValue {
  const profile = customer?.profile ?? null;
  return {
    dateOfBirth: profile?.dateOfBirth ?? "",
    sex: profile?.sex ?? "",
    bloodGroup: profile?.bloodGroup ?? "",
    allergies: profile?.allergies ?? "",
    conditions: profile?.conditions ?? "",
    emergencyName: profile?.emergencyName ?? "",
    emergencyPhone: profile?.emergencyPhone ?? "",
  };
}

/** The body's `profile`: the patient card's keys only (the salon keys are left as they are), null for a blank. */
export function patientBody(value: PatientValue) {
  const or = (text: string) => text.trim() || null;
  return {
    dateOfBirth: or(value.dateOfBirth),
    sex: or(value.sex),
    bloodGroup: or(value.bloodGroup),
    allergies: or(value.allergies),
    conditions: or(value.conditions),
    emergencyName: or(value.emergencyName),
    emergencyPhone: or(value.emergencyPhone),
  };
}

/** True when nothing is written on the card. */
export const patientEmpty = (value: PatientValue) => Object.values(patientBody(value)).every((entry) => entry === null);

/** Today in the browser, `YYYY-MM-DD`. */
const todayHere = () => new Date().toLocaleDateString("en-CA");

/**
 * CLN-C (D-943): the form's "Patient details" in a clinic (in place of the salon card): the day of birth, or the age when the
 * day is not known (kept as the year of birth), sex, blood group, allergies, long-term conditions and an emergency contact.
 * Allergies and conditions show as a warning on the visit, the appointment, the medical record and the prescription.
 */
export function PatientDetailsCard({ value, onChange, disabled }: { value: PatientValue; onChange: (value: PatientValue) => void; disabled: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const set = <K extends keyof PatientValue>(key: K, next: PatientValue[K]) => onChange({ ...value, [key]: next });
  const today = todayHere();
  const fullDay = /^\d{4}-\d{2}-\d{2}$/.test(value.dateOfBirth) ? value.dateOfBirth : "";
  const age = patientAge(value.dateOfBirth, today);

  return (
    <Card data-testid="customer-patient-details">
      <CardHeader>
        <CardTitle>{tSafe("customers.patient.title", "Patient details")}</CardTitle>
        <CardDescription>{tSafe("customers.patient.hint", "What the doctor should know before every visit. Allergies and long-term conditions show as a warning on the visit, the appointment and the prescription.")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="space-y-2">
            <Label htmlFor="customer-patient-dob">{tSafe("customers.patient.dateOfBirth", "Date of birth")}</Label>
            <DateField
              id="customer-patient-dob"
              value={fullDay}
              clearable
              yearPicker
              startMonth={new Date(FIRST_BIRTH_YEAR, 0, 1)}
              disableAfter={new Date()}
              disabled={disabled}
              onChange={(day) => set("dateOfBirth", day)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="customer-patient-age">{tSafe("customers.patient.age", "Or age (years)")}</Label>
            <NumberInput
              id="customer-patient-age"
              value={age ? age.years : undefined}
              min={0}
              max={130}
              normalize={(years) => Math.round(years)}
              disabled={disabled}
              onValueChange={(years) => set("dateOfBirth", years === undefined ? "" : (birthYearForAge(years, today) ?? value.dateOfBirth))}
            />
          </div>
          <p className="text-muted-foreground text-xs sm:col-span-2">
            {age?.approximate
              ? tSafe("customers.patient.ageOnly", "Only the age is known: born in {year}. Pick the date of birth when you know it.", { year: value.dateOfBirth })
              : tSafe("customers.patient.ageHint", "Type the age when the date of birth is not known.")}
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="customer-patient-sex">{tSafe("customers.patient.sex", "Sex")}</Label>
            <Select value={value.sex || NOT_SAID} disabled={disabled} onValueChange={(next) => set("sex", next === NOT_SAID ? "" : next)}>
              <SelectTrigger id="customer-patient-sex">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NOT_SAID}>{tSafe("customers.patient.notSaid", "Not said")}</SelectItem>
                {PATIENT_SEXES.map((sex) => (
                  <SelectItem key={sex} value={sex}>
                    {tSafe(`customers.patient.sexes.${sex}`, SEX_WORDS[sex])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="customer-patient-blood">{tSafe("customers.patient.bloodGroup", "Blood group")}</Label>
            <Select value={value.bloodGroup || NOT_SAID} disabled={disabled} onValueChange={(next) => set("bloodGroup", next === NOT_SAID ? "" : next)}>
              <SelectTrigger id="customer-patient-blood">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NOT_SAID}>{tSafe("customers.patient.notKnown", "Not known")}</SelectItem>
                {BLOOD_GROUPS.map((group) => (
                  <SelectItem key={group} value={group}>
                    {group}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor="customer-patient-allergies">{tSafe("customers.salon.allergies", "Allergies")}</Label>
          <Input
            id="customer-patient-allergies"
            value={value.allergies}
            maxLength={500}
            disabled={disabled}
            placeholder={tSafe("customers.patient.allergiesPlaceholder", "e.g. Penicillin, sulfa drugs, peanuts")}
            onChange={(event) => set("allergies", event.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="customer-patient-conditions">{tSafe("customers.patient.conditions", "Long-term conditions")}</Label>
          <Input
            id="customer-patient-conditions"
            value={value.conditions}
            maxLength={PATIENT_PROFILE_MAX.conditions}
            disabled={disabled}
            placeholder={tSafe("customers.patient.conditionsPlaceholder", "e.g. Diabetes, high blood pressure, asthma")}
            onChange={(event) => set("conditions", event.target.value)}
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="customer-patient-emergency-name">{tSafe("customers.patient.emergencyName", "Emergency contact (optional)")}</Label>
            <Input id="customer-patient-emergency-name" value={value.emergencyName} maxLength={PATIENT_PROFILE_MAX.emergencyName} disabled={disabled} onChange={(event) => set("emergencyName", event.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="customer-patient-emergency-phone">{tSafe("customers.patient.emergencyPhone", "Emergency contact's phone")}</Label>
            <Input id="customer-patient-emergency-phone" type="tel" autoComplete="off" value={value.emergencyPhone} maxLength={PATIENT_PROFILE_MAX.emergencyPhone} disabled={disabled} onChange={(event) => set("emergencyPhone", event.target.value)} />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

const SEX_WORDS: Record<(typeof PATIENT_SEXES)[number], string> = { female: "Female", male: "Male", other: "Other" };

"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { patientAge, type PatientAge } from "@/lib/customers/patient-profile";
import { cn } from "@/lib/utils";
import { patientCardOf, type PatientCard } from "./clinic-client";

type Words = (key: string, fallback: string, values?: Record<string, string | number>) => string;

/** "34 y", "about 34 y" (from the year alone), "8 mo" (under two years). Pure. */
export function patientAgeWords(age: PatientAge, words: Words): string {
  if (age.months !== null) return words("customers.patient.ageMonths", "{months} mo", { months: age.months });
  return age.approximate ? words("customers.patient.ageAbout", "about {years} y", { years: age.years }) : words("customers.patient.ageYears", "{years} y", { years: age.years });
}

/** "34 y · Male · B+": who the patient is at a glance; "" when none of it is told. Pure. */
export function patientSummaryLine(card: Pick<PatientCard, "dateOfBirth" | "sex" | "bloodGroup">, onDay: string, words: Words): string {
  const age = patientAge(card.dateOfBirth, onDay);
  return [age ? patientAgeWords(age, words) : null, card.sex ? words(`customers.patient.sexes.${card.sex}`, SEX_WORDS[card.sex]) : null, card.bloodGroup].filter(Boolean).join(" · ");
}

const SEX_WORDS: Record<NonNullable<PatientCard["sex"]>, string> = { female: "Female", male: "Male", other: "Other" };

/**
 * CLN-C (D-943): a patient's card (allergies, conditions, age, sex), read once per patient for whoever works with them in the
 * clinic. Null while it loads, or when it cannot be read (a person without a clinic key, a business that is not a clinic):
 * the screen then shows what it showed before.
 */
export function usePatientCard(customerId: string | null | undefined): PatientCard | null {
  const [card, setCard] = useState<PatientCard | null>(null);
  useEffect(() => {
    if (!customerId) {
      setCard(null);
      return;
    }
    let live = true;
    patientCardOf(customerId)
      .then((answer) => live && setCard(answer))
      .catch(() => live && setCard(null));
    return () => {
      live = false;
    };
  }, [customerId]);
  return card;
}

/**
 * CLN-C (D-943): what must be seen before the patient is touched: the allergies (danger) and long-term conditions (warning),
 * then age, sex and blood group. Nothing at all when the card says nothing. `onDay` is the day the age is counted on
 * (`YYYY-MM-DD`: the visit's day, or today).
 */
export function PatientAlert({ card, onDay, showSummary = true, className }: { card: PatientCard | null; onDay: string; showSummary?: boolean; className?: string }) {
  const words = useFallbackTranslator(useTranslations());
  if (!card) return null;
  const summary = showSummary ? patientSummaryLine(card, onDay, words) : "";
  if (!card.allergies && !card.conditions && !summary) return null;
  return (
    <div className={cn("space-y-1.5", className)} data-testid="patient-alert">
      {summary ? <p className="text-small text-ink-2" data-patient-summary>{summary}</p> : null}
      {card.allergies ? (
        <p role="note" className="rounded-control border border-status-danger-line bg-status-danger-soft px-3 py-1.5 text-small text-status-danger-ink" data-patient-allergies>
          <span className="font-semibold">{words("customers.patient.allergyWarning", "Allergy")}:</span> {card.allergies}
        </p>
      ) : null}
      {card.conditions ? (
        <p role="note" className="rounded-control border border-status-warning-line bg-status-warning-soft px-3 py-1.5 text-small text-status-warning-ink" data-patient-conditions>
          <span className="font-semibold">{words("customers.patient.conditions", "Long-term conditions")}:</span> {card.conditions}
        </p>
      ) : null}
    </div>
  );
}

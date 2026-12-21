"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { FactRow } from "@/components/common/fact-list";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { dayToLocalDate } from "@/lib/dates/date-filter";
import {
  ACTIVATION_SOURCES,
  BODY_CONDITIONS,
  SCREEN_CONDITIONS,
  UNIT_GRADES,
  type ActivationSource,
  type SerialUnit,
  type UnitFacts,
  type UnitGrade,
} from "@/lib/electronics/electronics-view";
import { useDays } from "@/lib/format/use-days";
import { UnitPhotosPanel } from "./unit-photos-panel";

const SOURCE_WORDS: Record<ActivationSource, string> = {
  store: "Set up in the shop",
  customer: "The customer",
  manufacturer: "The maker's portal",
  warranty_claim: "Found at a warranty claim",
  other: "Other",
};
const CONDITION_WORDS: Record<string, string> = { perfect: "Perfect", light_marks: "Light marks", scratched: "Scratched", cracked: "Cracked", dented: "Dented" };

type Unit = Pick<SerialUnit, "id" | "status" | "activation" | "grade">;

/** The grade's problems before it is sent, as the server checks them (pure). */
export function gradeFormProblem(battery: string): string | null {
  if (battery.trim() === "") return null;
  const value = Number(battery);
  return Number.isInteger(value) && value >= 0 && value <= 100 ? null : "Battery health is a whole percent, 0 to 100";
}

/**
 * BT T3 Electronics (D-771): a unit's activation and used grade on Inventory → Serial numbers, in an electronics shop
 * (`electronics.devices`). The activation: the day it was first switched on and who says so; "before sale" when it was on
 * while in stock or before its sale's day. The grade: A, B or C with battery health, screen, body, box and charger and a note;
 * a sold unit keeps the grade it was sold at. Each save is a step on the unit's history.
 *
 * POS-107 1D2: two cards of facts; "Record" or "Edit" opens the shared dialog (`FormDialog`), no form stands open.
 */
export function UnitConditionPanel({
  unit,
  today,
  canRecordActivation,
  canGrade,
  onSaved,
}: {
  unit: Unit;
  /** The shop's business day (an activation is never later). */
  today: string;
  canRecordActivation: boolean;
  canGrade: boolean;
  onSaved: (facts: UnitFacts) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const days = useDays();
  const [open, setOpen] = useState<"activation" | "grade" | null>(null);
  const sold = unit.status === "sold";
  const { activation, grade } = unit;
  const yes = tSafe("electronics.grade.included", "Included");
  const no = tSafe("electronics.grade.notIncluded", "Not included");
  const condition = (value: string) => tSafe(`electronics.grade.conditions.${value}`, CONDITION_WORDS[value] ?? value);

  return (
    <div className="grid items-start gap-4 lg:grid-cols-2" data-unit-condition="">
      <Card data-unit-activation="">
        <CardHeader className="min-h-9 items-center">
          <CardTitle>{tSafe("electronics.activation.title", "Activation")}</CardTitle>
          {canRecordActivation ? (
            <CardAction>
              <Button type="button" size="sm" variant="secondary" onClick={() => setOpen("activation")} data-edit-activation="">
                {activation ? tSafe("electronics.unit.edit", "Edit") : tSafe("electronics.unit.record", "Record")}
              </Button>
            </CardAction>
          ) : null}
        </CardHeader>
        <CardContent>
          {activation ? (
            <dl>
              <FactRow label={tSafe("electronics.activation.day", "Activated on")}>
                {days.day(activation.activatedOn)}
                {activation.beforeSale ? (
                  <Badge variant="warning" className="ms-2" data-activated-before-sale="">
                    {tSafe("electronics.activation.beforeSale", "Activated before sale")}
                  </Badge>
                ) : null}
              </FactRow>
              <FactRow label={tSafe("electronics.activation.source", "Who says so")}>{tSafe(`electronics.activation.sources.${activation.source}`, SOURCE_WORDS[activation.source])}</FactRow>
              {activation.note ? <FactRow label={tSafe("electronics.unit.note", "Note")}>{activation.note}</FactRow> : null}
            </dl>
          ) : (
            <p className="text-small text-ink-2">{tSafe("electronics.activation.none", "No activation recorded.")}</p>
          )}
        </CardContent>
      </Card>

      <Card data-unit-grade-panel="">
        <CardHeader className="min-h-9 items-center">
          <CardTitle>{tSafe("electronics.grade.title", "Used grade")}</CardTitle>
          {canGrade && !sold ? (
            <CardAction>
              <Button type="button" size="sm" variant="secondary" onClick={() => setOpen("grade")} data-edit-grade="">
                {grade ? tSafe("electronics.unit.edit", "Edit") : tSafe("electronics.unit.record", "Record")}
              </Button>
            </CardAction>
          ) : null}
        </CardHeader>
        <CardContent className="space-y-3">
          {grade ? (
            <dl data-unit-grade-now={grade.grade}>
              <FactRow label={tSafe("electronics.grade.grade", "Grade")}>{tSafe("electronics.grade.badge", "Grade {grade}", { grade: grade.grade })}</FactRow>
              {grade.batteryHealth != null ? <FactRow label={tSafe("electronics.grade.batteryLabel", "Battery health (%)")}>{grade.batteryHealth}%</FactRow> : null}
              {grade.screen ? <FactRow label={tSafe("electronics.grade.screen", "Screen")}>{condition(grade.screen)}</FactRow> : null}
              {grade.body ? <FactRow label={tSafe("electronics.grade.body", "Body")}>{condition(grade.body)}</FactRow> : null}
              <FactRow label={tSafe("electronics.grade.box", "Box included")}>{grade.boxIncluded ? yes : no}</FactRow>
              <FactRow label={tSafe("electronics.grade.charger", "Charger included")}>{grade.chargerIncluded ? yes : no}</FactRow>
              {grade.note ? <FactRow label={tSafe("electronics.unit.note", "Note")}>{grade.note}</FactRow> : null}
            </dl>
          ) : (
            <p className="text-small text-ink-2">{tSafe("electronics.grade.none", "Not graded.")}</p>
          )}
          {sold && grade ? <p className="text-caption text-ink-3">{tSafe("electronics.grade.soldKeeps", "Sold: it keeps the grade it was sold at.")}</p> : null}
          <UnitPhotosPanel serialId={unit.id} canEdit={canGrade} />
        </CardContent>
      </Card>

      {open === "activation" ? (
        <ActivationDialog unit={unit} today={today} onClose={() => setOpen(null)} onSaved={onSaved} />
      ) : open === "grade" ? (
        <GradeDialog unit={unit} onClose={() => setOpen(null)} onSaved={onSaved} />
      ) : null}
    </div>
  );
}

function ActivationDialog({ unit, today, onClose, onSaved }: { unit: Unit; today: string; onClose: () => void; onSaved: (facts: UnitFacts) => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [activatedOn, setActivatedOn] = useState(unit.activation?.activatedOn ?? today);
  const [source, setSource] = useState<ActivationSource>(unit.activation?.source ?? "customer");
  const [note, setNote] = useState(unit.activation?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (!activatedOn) return setError(tSafe("electronics.activation.dayNeeded", "Pick the day it was switched on"));
    if (activatedOn > today) return setError(tSafe("electronics.activation.future", "An activation cannot be later than today"));
    setBusy(true);
    setError(null);
    try {
      const facts = (await native(
        api.PUT("/api/v1/electronics/units/{serialId}/activation", { params: { path: { serialId: unit.id } }, body: { activatedOn, source, note: note.trim() || null } }),
      )) as UnitFacts;
      onSaved(facts);
      toast.success(tSafe("electronics.activation.saved", "Activation saved"));
      onClose();
    } catch (failure) {
      toast.error(describeApiError(failure, tSafe("electronics.activation.failed", "The activation was not saved")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <FormDialog
      size="sm"
      testId="activation-dialog"
      title={unit.activation ? tSafe("electronics.activation.editTitle", "Edit activation") : tSafe("electronics.activation.recordTitle", "Record activation")}
      onClose={onClose}
      foot={
        <>
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
            {tSafe("electronics.unit.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={busy} onClick={() => void save()} data-save-activation="">
            {tSafe("electronics.activation.save", "Save activation")}
          </Button>
        </>
      }
    >
      <FormSection>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField id="activation-day" label={tSafe("electronics.activation.day", "Activated on")} error={error}>
            <DateField id="activation-day" value={activatedOn} onChange={setActivatedOn} disableAfter={dayToLocalDate(today)} yearPicker invalid={Boolean(error)} />
          </FormField>
          <FormField id="activation-source" label={tSafe("electronics.activation.source", "Who says so")}>
            <NativeSelect id="activation-source" value={source} onChange={(event) => setSource(event.target.value as ActivationSource)}>
              {ACTIVATION_SOURCES.map((value) => (
                <option key={value} value={value}>
                  {tSafe(`electronics.activation.sources.${value}`, SOURCE_WORDS[value])}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          <FormField id="activation-note" label={tSafe("electronics.unit.noteOptional", "Note (optional)")} className="sm:col-span-2">
            <Input id="activation-note" maxLength={300} value={note} onChange={(event) => setNote(event.target.value)} />
          </FormField>
        </div>
      </FormSection>
    </FormDialog>
  );
}

function GradeDialog({ unit, onClose, onSaved }: { unit: Unit; onClose: () => void; onSaved: (facts: UnitFacts) => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [grade, setGrade] = useState<UnitGrade>(unit.grade?.grade ?? "A");
  const [battery, setBattery] = useState(unit.grade?.batteryHealth != null ? String(unit.grade.batteryHealth) : "");
  const [screen, setScreen] = useState<string>(unit.grade?.screen ?? "");
  const [body, setBody] = useState<string>(unit.grade?.body ?? "");
  const [box, setBox] = useState(unit.grade?.boxIncluded ?? false);
  const [charger, setCharger] = useState(unit.grade?.chargerIncluded ?? false);
  const [note, setNote] = useState(unit.grade?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [batteryError, setBatteryError] = useState<string | null>(null);
  const notSaid = tSafe("electronics.grade.notSaid", "Not said");

  async function save() {
    const problem = gradeFormProblem(battery);
    if (problem) return setBatteryError(tSafe("electronics.grade.battery", problem));
    setBatteryError(null);
    setBusy(true);
    try {
      const facts = (await native(
        api.PUT("/api/v1/electronics/units/{serialId}/grade", {
          params: { path: { serialId: unit.id } },
          body: {
            grade,
            batteryHealth: battery.trim() === "" ? null : Number(battery),
            screen: (screen || null) as (typeof SCREEN_CONDITIONS)[number] | null,
            body: (body || null) as (typeof BODY_CONDITIONS)[number] | null,
            boxIncluded: box,
            chargerIncluded: charger,
            note: note.trim() || null,
          },
        }),
      )) as UnitFacts;
      onSaved(facts);
      toast.success(tSafe("electronics.grade.saved", "Grade saved"));
      onClose();
    } catch (failure) {
      toast.error(describeApiError(failure, tSafe("electronics.grade.failed", "The grade was not saved")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <FormDialog
      size="sm"
      testId="grade-dialog"
      title={unit.grade ? tSafe("electronics.grade.editTitle", "Edit used grade") : tSafe("electronics.grade.recordTitle", "Record used grade")}
      onClose={onClose}
      foot={
        <>
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
            {tSafe("electronics.unit.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={busy} onClick={() => void save()} data-save-grade="">
            {tSafe("electronics.grade.save", "Save grade")}
          </Button>
        </>
      }
    >
      <FormSection>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField id="grade-grade" label={tSafe("electronics.grade.grade", "Grade")}>
            <NativeSelect id="grade-grade" value={grade} onChange={(event) => setGrade(event.target.value as UnitGrade)} data-grade-select="">
              {UNIT_GRADES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          <FormField id="grade-battery" label={tSafe("electronics.grade.batteryLabel", "Battery health (%)")} error={batteryError}>
            <Input id="grade-battery" inputMode="numeric" value={battery} onChange={(event) => setBattery(event.target.value)} data-grade-battery="" />
          </FormField>
          <FormField id="grade-screen" label={tSafe("electronics.grade.screen", "Screen")}>
            <NativeSelect id="grade-screen" value={screen} onChange={(event) => setScreen(event.target.value)}>
              <option value="">{notSaid}</option>
              {SCREEN_CONDITIONS.map((value) => (
                <option key={value} value={value}>
                  {tSafe(`electronics.grade.conditions.${value}`, CONDITION_WORDS[value] ?? value)}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          <FormField id="grade-body" label={tSafe("electronics.grade.body", "Body")}>
            <NativeSelect id="grade-body" value={body} onChange={(event) => setBody(event.target.value)}>
              <option value="">{notSaid}</option>
              {BODY_CONDITIONS.map((value) => (
                <option key={value} value={value}>
                  {tSafe(`electronics.grade.conditions.${value}`, CONDITION_WORDS[value] ?? value)}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          <div className="flex items-center gap-2">
            <Checkbox id="grade-box" checked={box} onCheckedChange={setBox} />
            <Label htmlFor="grade-box">{tSafe("electronics.grade.box", "Box included")}</Label>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox id="grade-charger" checked={charger} onCheckedChange={setCharger} />
            <Label htmlFor="grade-charger">{tSafe("electronics.grade.charger", "Charger included")}</Label>
          </div>
          <FormField id="grade-note" label={tSafe("electronics.grade.noteLabel", "What the buyer should know (optional)")} className="sm:col-span-2">
            <Input id="grade-note" maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
          </FormField>
        </div>
      </FormSection>
    </FormDialog>
  );
}

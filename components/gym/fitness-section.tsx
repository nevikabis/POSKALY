"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { Activity } from "@/components/icons/i/activity";
import type { PickedCustomer } from "@/components/jobs/job-pickers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { gymGet, gymPost, num, numOrNull, todayLocal, type DietPlan, type Measurement, type Progress, type WorkoutPlan } from "@/lib/gym/gym-api";
import type { GymCan } from "./gym-page";
import { CustomerField, DialogActions } from "./gym-ui";
import { TableFrame } from "@/components/common/table-frame";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

/**
 * BT G Gym & Club (D-779, 09 row 4): a member's fitness: measurements (weight, height, BMI worked out, body fat, girths,
 * photos) with the progress chart of a chosen field, workout plans (exercises with sets and reps by day) and diet plans
 * (meals with calories). A new plan may take over from the active one (it ends, kept as history).
 */

const FIELDS = ["weightKg", "bmi", "bodyFatPercent", "waistCm", "chestCm", "hipCm", "armCm", "thighCm"] as const;
const MEASURES = ["weightKg", "heightCm", "bodyFatPercent", "chestCm", "waistCm", "hipCm", "armCm", "thighCm"] as const;

export function FitnessSection({ can }: { can: GymCan }) {
  const t = useTranslations("gym.fitness");
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  return (
    <section className="space-y-4" data-testid="gym-fitness">
      <CustomerField className="max-w-sm space-y-1.5" value={customer} onChange={setCustomer} />
      {customer ? (
        <>
          <Measurements customerId={customer.id} can={can} />
          <Workouts customerId={customer.id} can={can} />
          <Diets customerId={customer.id} can={can} />
        </>
      ) : (
        <EmptyState kind="empty" icon={<Activity />} title={t("pick")} />
      )}
    </section>
  );
}

/** A small line chart of one field over time (inline SVG, no library). */
function ProgressChart({ series, label }: { series: Progress | undefined; label: string }) {
  const points = series?.points ?? [];
  if (points.length < 2) return <p className="text-small text-ink-3">{label}</p>;
  const width = 560;
  const height = 160;
  const pad = 24;
  const values = points.map((point) => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const x = (index: number) => pad + (index * (width - 2 * pad)) / (points.length - 1);
  const y = (value: number) => height - pad - ((value - min) * (height - 2 * pad)) / span;
  const path = points.map((point, index) => `${index === 0 ? "M" : "L"}${x(index).toFixed(1)},${y(point.value).toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-40 w-full max-w-[560px] text-action" role="img" aria-label={label}>
      <path d={path} fill="none" stroke="currentColor" strokeWidth={2} />
      {points.map((point, index) => (
        <g key={`${point.day}-${index}`}>
          <circle cx={x(index)} cy={y(point.value)} r={3} fill="currentColor" />
          {index === 0 || index === points.length - 1 ? (
            <text x={x(index)} y={y(point.value) - 8} textAnchor="middle" className="fill-current text-micro">{point.value}</text>
          ) : null}
        </g>
      ))}
      <text x={pad} y={height - 4} className="fill-current text-micro">{points[0]!.day}</text>
      <text x={width - pad} y={height - 4} textAnchor="end" className="fill-current text-micro">{points.at(-1)!.day}</text>
    </svg>
  );
}

function Measurements({ customerId, can }: { customerId: string; can: GymCan }) {
  const t = useTranslations("gym.fitness");
  const [data, setData] = useState<{ measurements: Measurement[]; progress: Progress[] } | null>(null);
  const [field, setField] = useState<(typeof FIELDS)[number]>("weightKg");
  const [draft, setDraft] = useState<Record<string, string> | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await gymGet(`/fitness/customers/${customerId}/measurements`));
    } catch (error) {
      setData({ measurements: [], progress: [] });
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [customerId, t]);
  useEffect(() => void load(), [load]);

  const save = async () => {
    if (!draft) return;
    try {
      const body: Record<string, unknown> = { measuredOn: draft.measuredOn || null, note: draft.note?.trim() || null, photoUrls: (draft.photoUrls ?? "").split(/\s+/).filter(Boolean) };
      for (const key of MEASURES) body[key] = numOrNull(draft[key] ?? "");
      await gymPost(`/fitness/customers/${customerId}/measurements`, body);
      setDraft(null);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  const series = data?.progress.find((row) => row.field === field);
  return (
    <div className="space-y-2 rounded-card border border-border bg-card p-4 shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-body font-semibold">{t("measurements")}</h2>
        <NativeSelect aria-label={t("chartField")} value={field} onChange={(event) => setField(event.target.value as typeof field)}>
          {FIELDS.map((value) => <option key={value} value={value}>{t(`fields.${value}`)}</option>)}
        </NativeSelect>
        {series && series.change !== null ? <span className="text-small text-ink-3">{t("change", { first: series.first ?? 0, latest: series.latest ?? 0, change: series.change })}</span> : null}
        {can.fitness && !draft ? <Button className="ms-auto" size="sm" onClick={() => setDraft({ measuredOn: todayLocal() })}>{t("measure")}</Button> : null}
      </div>
      <ProgressChart series={series} label={t("chartEmpty")} />
      {draft ? (
        <FormDialog size="lg" testId="gym-measure-form" title={t("measure")} onClose={() => setDraft(null)} foot={<DialogActions cancel={t("cancel")} verb={t("save")} onCancel={() => setDraft(null)} onConfirm={() => void save()} />}>
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <FormField id="gym-measure-day" label={t("day")}><DateField id="gym-measure-day" value={draft.measuredOn ?? ""} onChange={(value) => setDraft({ ...draft, measuredOn: value })} /></FormField>
              {MEASURES.map((key) => (
                <FormField key={key} id={`gym-measure-${key}`} label={t(`fields.${key}`)}><Input id={`gym-measure-${key}`} inputMode="decimal" value={draft[key] ?? ""} onChange={(event) => setDraft({ ...draft, [key]: event.target.value.replace(/[^\d.]/g, "") })} /></FormField>
              ))}
              <FormField id="gym-measure-photos" label={t("photos")} className="sm:col-span-2"><Input id="gym-measure-photos" value={draft.photoUrls ?? ""} onChange={(event) => setDraft({ ...draft, photoUrls: event.target.value })} /></FormField>
              <FormField id="gym-measure-note" label={t("note")}><Input id="gym-measure-note" value={draft.note ?? ""} onChange={(event) => setDraft({ ...draft, note: event.target.value })} /></FormField>
            </div>
          </FormSection>
        </FormDialog>
      ) : null}
      <TableFrame>
        <TableHeader>
          <TableRow>
            <TableHead>{t("day")}</TableHead>
            <TableHead className="text-end">{t("fields.weightKg")}</TableHead>
            <TableHead className="text-end">{t("fields.heightCm")}</TableHead>
            <TableHead className="text-end">{t("fields.bmi")}</TableHead>
            <TableHead className="text-end">{t("fields.bodyFatPercent")}</TableHead>
            <TableHead className="text-end">{t("fields.waistCm")}</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {(data?.measurements ?? []).map((row) => (
            <TableRow key={row.id}>
              <TableCell>{row.measuredOn}</TableCell>
              <TableCell className="text-end">{row.weightKg === null ? "—" : num(row.weightKg)}</TableCell>
              <TableCell className="text-end">{row.heightCm === null ? "—" : num(row.heightCm)}</TableCell>
              <TableCell className="text-end">{row.bmi === null ? "—" : num(row.bmi)} {row.bmiCategory ? <Badge>{t(`bmi.${row.bmiCategory}`)}</Badge> : null}</TableCell>
              <TableCell className="text-end">{row.bodyFatPercent === null ? "—" : num(row.bodyFatPercent)}</TableCell>
              <TableCell className="text-end">{row.waistCm === null ? "—" : num(row.waistCm)}</TableCell>
              <TableCell className="text-end">
                {row.photoUrls.map((url, index) => <a key={url} className="me-1 underline" href={url} target="_blank" rel="noreferrer">{t("photo", { n: index + 1 })}</a>)}
                {can.fitness ? <Button size="sm" variant="quiet" onClick={() => void gymPost(`/fitness/measurements/${row.id}/remove`).then(load).catch((error) => toast.error(describeApiError(error, t("saveFailed"))))}>{t("remove")}</Button> : null}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </TableFrame>
    </div>
  );
}

interface ExerciseDraft {
  dayLabel: string;
  exercise: string;
  sets: string;
  reps: string;
  weightKg: string;
}

function Workouts({ customerId, can }: { customerId: string; can: GymCan }) {
  const t = useTranslations("gym.fitness");
  const [plans, setPlans] = useState<WorkoutPlan[]>([]);
  const [draft, setDraft] = useState<{ name: string; goal: string; exercises: ExerciseDraft[] } | null>(null);

  const load = useCallback(async () => {
    try {
      setPlans((await gymGet<{ plans: WorkoutPlan[] }>(`/fitness/customers/${customerId}/workouts`)).plans);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [customerId, t]);
  useEffect(() => void load(), [load]);

  const blank = (): ExerciseDraft => ({ dayLabel: "Day 1", exercise: "", sets: "3", reps: "10", weightKg: "" });
  const save = async () => {
    if (!draft) return;
    try {
      await gymPost(`/fitness/customers/${customerId}/workouts`, {
        name: draft.name,
        goal: draft.goal.trim() || null,
        replaceActive: true,
        exercises: draft.exercises.filter((row) => row.exercise.trim()).map((row) => ({ dayLabel: row.dayLabel, exercise: row.exercise, sets: Number(row.sets) || 1, reps: row.reps, weightKg: numOrNull(row.weightKg) })),
      });
      setDraft(null);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  return (
    <div className="space-y-2 rounded-card border border-border bg-card p-4 shadow-card">
      <div className="flex items-center gap-2">
        <h2 className="text-body font-semibold">{t("workouts")}</h2>
        {can.fitness && !draft ? <Button className="ms-auto" size="sm" onClick={() => setDraft({ name: "", goal: "", exercises: [blank()] })}>{t("newWorkout")}</Button> : null}
      </div>
      {draft ? (
        <FormDialog size="lg" testId="gym-workout-form" title={t("newWorkout")} onClose={() => setDraft(null)} foot={<DialogActions cancel={t("cancel")} verb={t("save")} onCancel={() => setDraft(null)} disabled={!draft.name.trim()} onConfirm={() => void save()} />}>
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="gym-workout-name" label={t("planName")}><Input id="gym-workout-name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></FormField>
              <FormField id="gym-workout-goal" label={t("goal")}><Input id="gym-workout-goal" value={draft.goal} onChange={(event) => setDraft({ ...draft, goal: event.target.value })} /></FormField>
            </div>
          </FormSection>
          <FormSection title={t("exercise")} action={<Button type="button" size="sm" variant="quiet" onClick={() => setDraft({ ...draft, exercises: [...draft.exercises, { ...blank(), dayLabel: draft.exercises.at(-1)?.dayLabel ?? "Day 1" }] })}>{t("addExercise")}</Button>}>
            {draft.exercises.map((row, index) => (
              <div key={index} className="grid grid-cols-2 gap-3 sm:grid-cols-[7rem_minmax(0,1fr)_5rem_6rem_6rem]">
                <FormField id={`gym-workout-day-${index}`} label={t("dayLabel")}><Input id={`gym-workout-day-${index}`} value={row.dayLabel} onChange={(event) => setDraft({ ...draft, exercises: draft.exercises.map((entry, at) => (at === index ? { ...entry, dayLabel: event.target.value } : entry)) })} /></FormField>
                <FormField id={`gym-workout-exercise-${index}`} label={t("exercise")}><Input id={`gym-workout-exercise-${index}`} value={row.exercise} onChange={(event) => setDraft({ ...draft, exercises: draft.exercises.map((entry, at) => (at === index ? { ...entry, exercise: event.target.value } : entry)) })} /></FormField>
                <FormField id={`gym-workout-sets-${index}`} label={t("sets")}><Input id={`gym-workout-sets-${index}`} inputMode="numeric" value={row.sets} onChange={(event) => setDraft({ ...draft, exercises: draft.exercises.map((entry, at) => (at === index ? { ...entry, sets: event.target.value.replace(/\D/g, "") } : entry)) })} /></FormField>
                <FormField id={`gym-workout-reps-${index}`} label={t("reps")}><Input id={`gym-workout-reps-${index}`} value={row.reps} onChange={(event) => setDraft({ ...draft, exercises: draft.exercises.map((entry, at) => (at === index ? { ...entry, reps: event.target.value } : entry)) })} /></FormField>
                <FormField id={`gym-workout-weight-${index}`} label={t("weight")}><Input id={`gym-workout-weight-${index}`} inputMode="decimal" value={row.weightKg} onChange={(event) => setDraft({ ...draft, exercises: draft.exercises.map((entry, at) => (at === index ? { ...entry, weightKg: event.target.value.replace(/[^\d.]/g, "") } : entry)) })} /></FormField>
              </div>
            ))}
          </FormSection>
        </FormDialog>
      ) : null}
      {plans.map((plan) => (
        <div key={plan.id} className="rounded-field border border-border p-3 text-small">
          <p className="font-medium">
            {plan.name} {plan.status === "ended" ? <Badge>{t("ended")}</Badge> : null} <span className="text-ink-3">{plan.startsOn}{plan.endsOn ? ` – ${plan.endsOn}` : ""}{plan.goal ? ` · ${plan.goal}` : ""}</span>
            {can.fitness && plan.status === "active" ? <Button className="ms-2" size="sm" variant="quiet" onClick={() => void gymPost(`/fitness/workouts/${plan.id}/end`).then(load).catch((error) => toast.error(describeApiError(error, t("saveFailed"))))}>{t("end")}</Button> : null}
          </p>
          <ul className="mt-1 space-y-0.5">
            {plan.exercises.map((row) => <li key={row.id}><span className="text-ink-3">{row.dayLabel}:</span> {row.exercise} · {row.sets} × {row.reps}{row.weightKg ? ` @ ${num(row.weightKg)} kg` : ""}</li>)}
          </ul>
        </div>
      ))}
    </div>
  );
}

interface MealDraft {
  time: string;
  label: string;
  items: string;
  calories: string;
}

function Diets({ customerId, can }: { customerId: string; can: GymCan }) {
  const t = useTranslations("gym.fitness");
  const [plans, setPlans] = useState<DietPlan[]>([]);
  const [draft, setDraft] = useState<{ name: string; caloriesTarget: string; proteinGrams: string; meals: MealDraft[] } | null>(null);

  const load = useCallback(async () => {
    try {
      setPlans((await gymGet<{ plans: DietPlan[] }>(`/fitness/customers/${customerId}/diets`)).plans);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [customerId, t]);
  useEffect(() => void load(), [load]);

  const save = async () => {
    if (!draft) return;
    try {
      await gymPost(`/fitness/customers/${customerId}/diets`, {
        name: draft.name,
        caloriesTarget: numOrNull(draft.caloriesTarget),
        proteinGrams: numOrNull(draft.proteinGrams),
        replaceActive: true,
        meals: draft.meals.filter((row) => row.label.trim() && row.items.trim()).map((row) => ({ time: row.time || null, label: row.label, items: row.items, calories: numOrNull(row.calories) })),
      });
      setDraft(null);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  const blank = (): MealDraft => ({ time: "", label: "", items: "", calories: "" });
  return (
    <div className="space-y-2 rounded-card border border-border bg-card p-4 shadow-card">
      <div className="flex items-center gap-2">
        <h2 className="text-body font-semibold">{t("diets")}</h2>
        {can.fitness && !draft ? <Button className="ms-auto" size="sm" onClick={() => setDraft({ name: "", caloriesTarget: "", proteinGrams: "", meals: [blank()] })}>{t("newDiet")}</Button> : null}
      </div>
      {draft ? (
        <FormDialog size="lg" testId="gym-diet-form" title={t("newDiet")} onClose={() => setDraft(null)} foot={<DialogActions cancel={t("cancel")} verb={t("save")} onCancel={() => setDraft(null)} disabled={!draft.name.trim()} onConfirm={() => void save()} />}>
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-3">
              <FormField id="gym-diet-name" label={t("planName")}><Input id="gym-diet-name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></FormField>
              <FormField id="gym-diet-calories" label={t("calories")}><Input id="gym-diet-calories" inputMode="numeric" value={draft.caloriesTarget} onChange={(event) => setDraft({ ...draft, caloriesTarget: event.target.value.replace(/\D/g, "") })} /></FormField>
              <FormField id="gym-diet-protein" label={t("protein")}><Input id="gym-diet-protein" inputMode="numeric" value={draft.proteinGrams} onChange={(event) => setDraft({ ...draft, proteinGrams: event.target.value.replace(/\D/g, "") })} /></FormField>
            </div>
          </FormSection>
          <FormSection title={t("meal")} action={<Button type="button" size="sm" variant="quiet" onClick={() => setDraft({ ...draft, meals: [...draft.meals, blank()] })}>{t("addMeal")}</Button>}>
            {draft.meals.map((row, index) => (
              <div key={index} className="grid grid-cols-2 gap-3 sm:grid-cols-[9rem_10rem_minmax(0,1fr)_7rem]">
                <FormField id={`gym-diet-time-${index}`} label={t("time")}><Input id={`gym-diet-time-${index}`} type="time" value={row.time} onChange={(event) => setDraft({ ...draft, meals: draft.meals.map((entry, at) => (at === index ? { ...entry, time: event.target.value } : entry)) })} /></FormField>
                <FormField id={`gym-diet-meal-${index}`} label={t("meal")}><Input id={`gym-diet-meal-${index}`} value={row.label} onChange={(event) => setDraft({ ...draft, meals: draft.meals.map((entry, at) => (at === index ? { ...entry, label: event.target.value } : entry)) })} /></FormField>
                <FormField id={`gym-diet-items-${index}`} label={t("items")}><Input id={`gym-diet-items-${index}`} value={row.items} onChange={(event) => setDraft({ ...draft, meals: draft.meals.map((entry, at) => (at === index ? { ...entry, items: event.target.value } : entry)) })} /></FormField>
                <FormField id={`gym-diet-kcal-${index}`} label={t("calories")}><Input id={`gym-diet-kcal-${index}`} inputMode="numeric" value={row.calories} onChange={(event) => setDraft({ ...draft, meals: draft.meals.map((entry, at) => (at === index ? { ...entry, calories: event.target.value.replace(/\D/g, "") } : entry)) })} /></FormField>
              </div>
            ))}
          </FormSection>
        </FormDialog>
      ) : null}
      {plans.map((plan) => (
        <div key={plan.id} className="rounded-field border border-border p-3 text-small">
          <p className="font-medium">
            {plan.name} {plan.status === "ended" ? <Badge>{t("ended")}</Badge> : null} <span className="text-ink-3">{t("dietLine", { calories: plan.caloriesTarget ?? "—", protein: plan.proteinGrams ?? "—", meals: plan.mealCalories })}</span>
            {can.fitness && plan.status === "active" ? <Button className="ms-2" size="sm" variant="quiet" onClick={() => void gymPost(`/fitness/diets/${plan.id}/end`).then(load).catch((error) => toast.error(describeApiError(error, t("saveFailed"))))}>{t("end")}</Button> : null}
          </p>
          <ul className="mt-1 space-y-0.5">
            {plan.meals.map((meal, index) => <li key={index}>{meal.time ? <span className="text-ink-3">{meal.time} </span> : null}{meal.label}: {meal.items}{meal.calories !== null ? ` · ${meal.calories} kcal` : ""}</li>)}
          </ul>
        </div>
      ))}
    </div>
  );
}

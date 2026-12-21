"use client";

import { useEffect, useState } from "react";
import { Globe } from "@/components/icons/i/globe";
import { Plus } from "@/components/icons/i/plus";
import { X } from "@/components/icons/i/x";
import { Button, PlainButton } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import { getServiceBooking, listResources, listSkills, readAppointmentSettings, saveServiceBooking, type ServiceBooking } from "@/components/appointments/appointments-client";
import { durationLabel, useSay } from "@/components/appointments/format";

const SWATCHES = ["blue", "green", "amber", "red", "violet", "cyan", "pink", "lime"] as const;
const SWATCH_CLASS: Record<(typeof SWATCHES)[number], string> = { blue: "bg-cat-blue-soft", green: "bg-cat-green-soft", amber: "bg-cat-amber-soft", red: "bg-cat-red-soft", violet: "bg-cat-violet-soft", cyan: "bg-cat-cyan-soft", pink: "bg-cat-pink-soft", lime: "bg-cat-lime-soft" };
const DURATIONS = Array.from({ length: 96 }, (_, index) => (index + 1) * 5);

/**
 * SV1 Booking fields on a service (A3 card "Booking", after Pricing; one call site in the product form): make a service product
 * bookable: length, buffers, how many at once, who and what it needs, online and deposit. It exists only for a product of kind
 * `service` with the appointments plan feature on: when the route answers a refusal (feature off, no permission) the card is not drawn.
 * It saves through `PUT /api/v1/appointments/services/:productId` (the product itself is saved by the form's own Save).
 * HC lane A (D-810, HC-04): with the appointments module or its plan feature off for the shop (a hotel, by default) the card
 * asks nothing: the refusal it used to read raised the "Not part of your plan" popup on every service product's save.
 */
/** The booking a new service is created with (its card on the create form); the rest is set on the saved product's card. */
export interface NewServiceBooking {
  isBookable: boolean;
  durationMinutes: number;
}

export const NEW_SERVICE_BOOKING: NewServiceBooking = { isBookable: true, durationMinutes: 30 };

/** Saves a just-created service's booking (Bookable, Duration), every other detail at its default (shown on the booking page while bookable). */
export function saveNewServiceBooking(productId: string, booking: NewServiceBooking) {
  return saveServiceBooking(productId, {
    isBookable: booking.isBookable,
    durationMinutes: booking.durationMinutes,
    bufferBeforeMinutes: 0,
    bufferAfterMinutes: 0,
    capacity: 1,
    colour: null,
    skillsNeeded: [],
    levelPricing: false,
    levelPrices: [],
    // A new bookable service shows on the booking page.
    bookableOnline: booking.isBookable,
    deposit: { kind: "none", value: null },
    resources: [],
  });
}

/**
 * The Booking card of a service not saved yet: Bookable and Duration, saved with the product by the form's Save (it used to
 * appear only after the first save). The form draws it only where the shop books services (`appointmentsOn`).
 */
export function NewServiceBookingFields({ value, onChange, disabled = false }: { value: NewServiceBooking; onChange: (next: NewServiceBooking) => void; disabled?: boolean }) {
  const say = useSay();
  return (
    <Card data-testid="service-booking-card-new">
      <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle>{say("service.title", "Booking")}</CardTitle>
          <p className="mt-1 text-small text-ink-2">{say("service.help", "Let staff and customers book this service on the calendar.")}</p>
        </div>
        <label className="flex items-center gap-2 text-small font-medium"><span>{say("service.bookable", "Bookable")}</span><Switch checked={value.isBookable} disabled={disabled} onCheckedChange={(on) => onChange({ ...value, isBookable: on })} /></label>
      </CardHeader>
      {value.isBookable ? (
        <CardContent className="space-y-2">
          <div className="max-w-sm space-y-1.5"><Label htmlFor="sv-new-duration">{say("service.duration", "Duration")}</Label><NativeSelect id="sv-new-duration" disabled={disabled} value={value.durationMinutes} onChange={(event) => onChange({ ...value, durationMinutes: Number(event.target.value) })}>{DURATIONS.map((minutes) => <option key={minutes} value={minutes}>{durationLabel(minutes)}</option>)}</NativeSelect></div>
          <p className="text-caption text-ink-3">{say("service.moreAfterSave", "Buffers, staff skills, resources and online booking are set here once the service is saved.")}</p>
        </CardContent>
      ) : null}
    </Card>
  );
}

export function ServiceFields({ productId, canEdit = true }: { productId: string; canEdit?: boolean }) {
  const say = useSay();
  const [state, setState] = useState<"loading" | "off" | "ready">("loading");
  const [value, setValue] = useState<ServiceBooking | null>(null);
  const [levels, setLevels] = useState<Array<{ id: string; name: string }>>([]);
  const [resources, setResources] = useState<Array<{ id: string; name: string }>>([]);
  const [skills, setSkills] = useState<string[]>([]);
  const [skillDraft, setSkillDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    getServiceBooking(productId)
      .then((answer) => {
        if (!live) return;
        setValue(answer);
        setState("ready");
      })
      .catch(() => live && setState("off"));
    readAppointmentSettings().then((answer) => live && setLevels(((answer.data.levels as Array<{ id: string; name: string }> | undefined) ?? []))).catch(() => undefined);
    listResources().then((answer) => live && setResources(answer.items.map((row) => ({ id: row.id, name: row.name })))).catch(() => undefined);
    listSkills().then((answer) => live && setSkills(answer.items)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [productId]);

  if (state === "off") return null;
  if (state === "loading" || !value) return <Skeleton className="h-40 w-full" aria-busy="true" />;
  const v = value;
  const patch = (next: Partial<ServiceBooking>) => setValue({ ...v, ...next });
  const edit = canEdit;

  const save = async () => {
    if (v.durationMinutes < 5) return void setProblem(say("service.durationMin", "Duration must be at least 5 minutes"));
    if (v.resources.some((row) => !row.resourceId && !row.resourceType)) return void setProblem(say("service.chooseResource", "Choose a resource"));
    setBusy(true);
    setProblem(null);
    try {
      const saved = await saveServiceBooking(productId, {
        isBookable: v.isBookable,
        durationMinutes: v.durationMinutes,
        bufferBeforeMinutes: v.bufferBeforeMinutes,
        bufferAfterMinutes: v.bufferAfterMinutes,
        capacity: v.capacity,
        colour: v.colour,
        skillsNeeded: v.skillsNeeded,
        levelPricing: v.levelPricing,
        levelPrices: v.levelPrices.map((row) => ({ levelId: row.levelId, price: Number(row.price), durationMinutes: row.durationMinutes })),
        bookableOnline: v.bookableOnline,
        deposit: { kind: v.deposit.kind, value: v.deposit.kind === "none" || v.deposit.value === null || v.deposit.value === "" ? null : Number(v.deposit.value) },
        resources: v.resources,
      });
      setValue(saved);
      toast.success(say("service.saved", "Booking details saved"));
    } catch (caught) {
      setProblem(describeApiError(caught, say("drawer.failed", "That did not work")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card data-testid="service-booking-card">
      <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle>{say("service.title", "Booking")}</CardTitle>
          <p className="mt-1 text-small text-ink-2">{say("service.help", "Let staff and customers book this service on the calendar.")}</p>
        </div>
        <label className="flex items-center gap-2 text-small font-medium"><span>{say("service.bookable", "Bookable")}</span><Switch checked={v.isBookable} disabled={!edit} onCheckedChange={(on) => patch({ isBookable: on, ...(on && !v.isBookable ? { bookableOnline: true } : {}) })} /></label>
      </CardHeader>
      {v.isBookable ? (
        <CardContent className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="sv-duration">{say("service.duration", "Duration")}</Label><NativeSelect id="sv-duration" disabled={!edit} value={v.durationMinutes} onChange={(event) => patch({ durationMinutes: Number(event.target.value) })}>{DURATIONS.map((minutes) => <option key={minutes} value={minutes}>{durationLabel(minutes)}</option>)}</NativeSelect></div>
            <div className="space-y-1.5"><Label id="sv-colour">{say("service.colour", "Colour")}</Label><div role="radiogroup" aria-labelledby="sv-colour" className="flex flex-wrap gap-2">{SWATCHES.map((name) => <PlainButton key={name} type="button" role="radio" aria-checked={v.colour === name} aria-label={name} disabled={!edit} onClick={() => patch({ colour: name })} className={cn("size-6 rounded-full border-2", SWATCH_CLASS[name], v.colour === name ? "border-action" : "border-transparent")} />)}</div></div>
            <div className="space-y-1.5"><Label htmlFor="sv-before">{say("service.bufferBefore", "Buffer before")}</Label><Input id="sv-before" type="number" min={0} max={240} disabled={!edit} value={v.bufferBeforeMinutes} onChange={(event) => patch({ bufferBeforeMinutes: Math.max(0, Number(event.target.value) || 0) })} /></div>
            <div className="space-y-1.5"><Label htmlFor="sv-after">{say("service.bufferAfter", "Buffer after")}</Label><Input id="sv-after" type="number" min={0} max={240} disabled={!edit} value={v.bufferAfterMinutes} onChange={(event) => patch({ bufferAfterMinutes: Math.max(0, Number(event.target.value) || 0) })} /></div>
            <p className="text-caption text-ink-3 sm:col-span-2">{say("service.bufferHelp", "Kept free for set-up and clean-up. Customers do not see it.")}</p>
            <div className="space-y-1.5"><Label htmlFor="sv-cap">{say("service.capacity", "Customers at once")}</Label><Input id="sv-cap" type="number" min={1} max={200} disabled={!edit} value={v.capacity} onChange={(event) => patch({ capacity: Math.max(1, Number(event.target.value) || 1) })} /><p className="text-caption text-ink-3">{say("service.capacityHelp", "More than 1 for classes and groups")}</p></div>
          </div>

          <section className="space-y-3 border-t border-border pt-5">
            <h3 className="text-small font-semibold text-ink">{say("service.who", "Who does it")}</h3>
            <div className="space-y-1.5"><Label htmlFor="sv-skill">{say("service.skills", "Skills needed")}</Label>
              <div className="flex flex-wrap gap-1.5">{v.skillsNeeded.map((skill) => <span key={skill} className="inline-flex items-center gap-1 rounded-full bg-subtle px-2.5 py-0.5 text-small">{skill}{edit ? <PlainButton type="button" aria-label={say("create.remove", "Remove")} onClick={() => patch({ skillsNeeded: v.skillsNeeded.filter((entry) => entry !== skill) })}><X className="size-3" aria-hidden /></PlainButton> : null}</span>)}</div>
              {edit ? <div className="flex gap-2"><Input id="sv-skill" list="sv-skills" className="max-w-60" value={skillDraft} placeholder={say("service.createSkill", "Create skill")} onChange={(event) => setSkillDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && skillDraft.trim()) { event.preventDefault(); patch({ skillsNeeded: [...new Set([...v.skillsNeeded, skillDraft.trim()])] }); setSkillDraft(""); } }} /><datalist id="sv-skills">{skills.map((skill) => <option key={skill} value={skill} />)}</datalist></div> : null}
            </div>
            <label className="flex items-center justify-between text-small"><span>{say("service.levelPricing", "Price by staff level")}</span><Switch checked={v.levelPricing} disabled={!edit} onCheckedChange={(on) => patch({ levelPricing: on })} /></label>
            {v.levelPricing ? (
              <div className="space-y-2 rounded-field bg-subtle p-3">
                {v.levelPrices.map((row, index) => (
                  <div key={`${row.levelId}-${index}`} className="grid grid-cols-[1fr_120px_110px_auto] items-center gap-2 max-sm:grid-cols-2">
                    <NativeSelect aria-label={say("service.level", "Level")} disabled={!edit} value={row.levelId} onChange={(event) => patch({ levelPrices: v.levelPrices.map((entry, at) => (at === index ? { ...entry, levelId: event.target.value } : entry)) })}>{levels.map((level) => <option key={level.id} value={level.id}>{level.name}</option>)}</NativeSelect>
                    <Input type="number" min={0} aria-label={say("service.price", "Price")} disabled={!edit} value={row.price} onChange={(event) => patch({ levelPrices: v.levelPrices.map((entry, at) => (at === index ? { ...entry, price: event.target.value } : entry)) })} />
                    <Input type="number" min={5} aria-label={say("service.duration", "Duration")} placeholder={say("service.same", "Same")} disabled={!edit} value={row.durationMinutes ?? ""} onChange={(event) => patch({ levelPrices: v.levelPrices.map((entry, at) => (at === index ? { ...entry, durationMinutes: event.target.value ? Number(event.target.value) : null } : entry)) })} />
                    {edit ? <Button variant="ghost" size="icon" aria-label={say("create.remove", "Remove")} onClick={() => patch({ levelPrices: v.levelPrices.filter((_, at) => at !== index) })}><X className="size-4" aria-hidden /></Button> : null}
                  </div>
                ))}
                {edit && levels.length > 0 ? <Button variant="ghost" size="sm" onClick={() => patch({ levelPrices: [...v.levelPrices, { levelId: levels[0]!.id, price: v.price, durationMinutes: null }] })}><Plus className="me-1 size-3.5" aria-hidden />{say("service.addLevel", "Add level")}</Button> : null}
                {levels.length === 0 ? <p className="text-small text-ink-2">{say("service.noLevels", "Add staff levels in Staff and skills first.")}</p> : null}
              </div>
            ) : null}
          </section>

          <section className="space-y-3 border-t border-border pt-5">
            <h3 className="text-small font-semibold text-ink">{say("service.needs", "What it needs")}</h3>
            {v.resources.map((row, index) => (
              <div key={index} className="flex items-center gap-2">
                <NativeSelect aria-label={say("service.resource", "Resource")} className="max-w-72" disabled={!edit} value={row.resourceId ?? (row.resourceType ? `type:${row.resourceType}` : "")} onChange={(event) => { const pick = event.target.value; patch({ resources: v.resources.map((entry, at) => (at === index ? pick.startsWith("type:") ? { ...entry, resourceId: null, resourceType: pick.slice(5) } : { ...entry, resourceId: pick || null, resourceType: null } : entry)) }); }}>
                  <option value="">{say("service.chooseResource", "Choose a resource")}</option>
                  {resources.map((resource) => <option key={resource.id} value={resource.id}>{resource.name}</option>)}
                </NativeSelect>
                <Input type="number" min={1} max={20} className="w-20" aria-label={say("service.howMany", "How many")} disabled={!edit} value={row.quantity} onChange={(event) => patch({ resources: v.resources.map((entry, at) => (at === index ? { ...entry, quantity: Math.max(1, Number(event.target.value) || 1) } : entry)) })} />
                {edit ? <Button variant="ghost" size="icon" aria-label={say("create.remove", "Remove")} onClick={() => patch({ resources: v.resources.filter((_, at) => at !== index) })}><X className="size-4" aria-hidden /></Button> : null}
              </div>
            ))}
            {edit ? <Button variant="ghost" size="sm" onClick={() => patch({ resources: [...v.resources, { resourceId: null, resourceType: null, quantity: 1 }] })}><Plus className="me-1 size-3.5" aria-hidden />{say("service.addResource", "Add resource")}</Button> : null}
            <p className="text-caption text-ink-3">{say("service.needsHelp", "An appointment waits until one of each is free.")}</p>
          </section>

          <section className="space-y-3 border-t border-border pt-5">
            <label className="flex items-center justify-between gap-3 text-small"><span className="flex items-center gap-2"><Globe className="size-4 text-ink-2" aria-hidden />{say("service.online", "Show on the booking page")}</span><Switch checked={v.bookableOnline} disabled={!edit} onCheckedChange={(on) => patch({ bookableOnline: on })} /></label>
            {v.bookableOnline ? (
              <div className="space-y-1.5">
                <Label htmlFor="sv-deposit">{say("service.deposit", "Deposit")}</Label>
                <div className="flex flex-wrap items-center gap-2">
                  <div role="group" className="inline-flex rounded-full border border-border p-0.5">{(["none", "fixed", "percent"] as const).map((kind) => <Button key={kind} type="button" size="sm" variant={v.deposit.kind === kind ? "secondary" : "ghost"} aria-pressed={v.deposit.kind === kind} disabled={!edit} onClick={() => patch({ deposit: { kind, value: kind === "none" ? null : v.deposit.value } })}>{kind === "none" ? say("service.none", "None") : kind === "fixed" ? say("service.fixed", "Fixed") : say("service.percent", "Percent")}</Button>)}</div>
                  {v.deposit.kind !== "none" ? <Input id="sv-deposit" type="number" min={0} className="w-40" disabled={!edit} value={v.deposit.value ?? ""} onChange={(event) => patch({ deposit: { ...v.deposit, value: event.target.value } })} /> : null}
                </div>
                <p className="text-caption text-ink-3">{say("service.depositHelp", "Taken by PayMate when the customer books online. Kept or refunded by your cancellation policy.")}</p>
              </div>
            ) : null}
          </section>
        </CardContent>
      ) : null}
      {problem ? <p role="alert" className="px-6 pb-2 text-small text-status-danger-ink">{problem}</p> : null}
      {edit ? <div className="flex justify-end px-6 pb-6"><Button variant="outline" disabled={busy} onClick={() => void save()}>{say("service.save", "Save booking details")}</Button></div> : null}
    </Card>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy } from "@/components/icons/i/copy";
import { Globe } from "@/components/icons/i/globe";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { EmptyState } from "@/components/common/empty-state";
import { OptionCard, OptionCardGroup } from "@/components/common/option-card";
import { FormActionBar } from "@/components/common/action-bar";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { describeApiError } from "@/lib/api/client";
import { APPOINTMENT_BOUNDS, DEFAULT_APPOINTMENT_SETTINGS, DEFAULT_BOOKING_PAGE, type AppointmentSettings, type BookingPageSettings, type MessageChannel, type MessageRule } from "@/lib/appointments/appointment-settings";
import { listBranches, readAppointmentSettings, writeAppointmentSettings } from "./appointments-client";
import { useSay, type Say } from "./format";

/** The `appointments` section of Settings, read and saved whole (`PUT /api/settings`, fingerprint kept), with defaults filled in. */
function useAppointmentSettings(say: Say) {
  const [settings, setSettings] = useState<AppointmentSettings | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [saved, setSaved] = useState("");
  const [failed, setFailed] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const load = useCallback(() => {
    setFailed(null);
    readAppointmentSettings()
      .then((answer) => {
        const merged = { ...DEFAULT_APPOINTMENT_SETTINGS, ...(answer.data as Partial<AppointmentSettings>) } as AppointmentSettings;
        setSettings(merged);
        setVersion(answer.version);
        setSaved(JSON.stringify(merged));
      })
      .catch((caught) => setFailed(describeApiError(caught, say("settings.loadFailed", "Could not load the settings"))));
  }, [say]);
  useEffect(() => load(), [load]);
  const save = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      await writeAppointmentSettings(settings, version);
      toast.success(say("settings.saved", "Settings saved"));
      load();
    } catch (caught) {
      toast.error(describeApiError(caught, say("settings.saveFailed", "Could not save the settings")));
    } finally {
      setSaving(false);
    }
  };
  return { settings, setSettings, failed, load, save, saving, dirty: settings !== null && JSON.stringify(settings) !== saved };
}

/** The page's one save bar (B3): sticky at the foot of the column, shown once something changed; Discard reads the saved settings again. */
function SaveBar({ dirty, saving, onSave, onDiscard, say }: { dirty: boolean; saving: boolean; onSave: () => void; onDiscard: () => void; say: Say }) {
  return (
    <FormActionBar
      mode="edit"
      dirty={dirty}
      saving={saving}
      note={say("settings.unsaved", "Unsaved changes")}
      saveLabel={say("common.save", "Save")}
      cancelLabel={say("settings.discard", "Discard")}
      onSave={onSave}
      onCancel={onDiscard}
    />
  );
}

const Loading = () => <div className="space-y-4" aria-busy="true">{[0, 1, 2, 3].map((row) => <Skeleton key={row} className="h-32 w-full" />)}</div>;

function NumberField({ id, label, value, min, max, onChange, suffix }: { id: string; label: string; value: number; min: number; max: number; onChange: (value: number) => void; suffix?: string }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-2"><Input id={id} type="number" className="w-28" min={min} max={max} value={value} onChange={(event) => onChange(Math.min(max, Math.max(min, Number(event.target.value) || min)))} />{suffix ? <span className="text-small text-ink-2">{suffix}</span> : null}</div>
    </div>
  );
}

function ToggleLine({ title, hint, checked, onChange, children }: { title: string; hint?: string; checked: boolean; onChange: (value: boolean) => void; children?: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <label className="flex items-start justify-between gap-4"><span><span className="block text-body text-ink">{title}</span>{hint ? <span className="block text-small text-ink-2">{hint}</span> : null}</span><Switch checked={checked} onCheckedChange={onChange} /></label>
      {checked ? children : null}
    </div>
  );
}

/** SV4's late and no-show choice: Keep the deposit · Charge a fee ([amount]) · Nothing. */
function LateChoice({ label, value, onChange, say }: { label: string; value: AppointmentSettings["lateCancel"]; onChange: (value: AppointmentSettings["lateCancel"]) => void; say: Say }) {
  return (
    <div className="space-y-2">
      <p className="text-small font-medium text-ink">{label}</p>
      <OptionCardGroup value={value.action} onValueChange={(action) => onChange({ ...value, action: action as typeof value.action })} className="gap-2">
        <OptionCard value="keep_deposit" title={say("policies.keepDeposit", "Keep the deposit")} />
        <OptionCard value="fee" title={say("policies.fee", "Charge a fee")} />
        <OptionCard value="nothing" title={say("policies.nothing", "Nothing")} />
      </OptionCardGroup>
      {value.action === "fee" ? <Input type="number" min={0} className="w-40" aria-label={say("policies.feeAmount", "Fee amount")} value={value.fee} onChange={(event) => onChange({ ...value, fee: Math.max(0, Number(event.target.value) || 0) })} /> : null}
    </div>
  );
}

const CHANNELS: Array<{ id: MessageChannel; label: string; ready: boolean }> = [{ id: "sms", label: "SMS", ready: true }, { id: "email", label: "Email", ready: true }, { id: "whatsapp", label: "WhatsApp", ready: false }, { id: "telegram", label: "Telegram", ready: false }];

function MessageLine({ title, rule, onChange, say }: { title: string; rule: MessageRule; onChange: (rule: MessageRule) => void; say: Say }) {
  return (
    <ToggleLine title={title} checked={rule.on} onChange={(on) => onChange({ ...rule, on })}>
      <div className="flex flex-wrap gap-3">
        {CHANNELS.filter((channel) => channel.ready).map((channel) => (
          <label key={channel.id} className="inline-flex items-center gap-1.5 rounded-full border border-border-strong px-3 py-1 text-small"><Checkbox checked={rule.channels.includes(channel.id)} onCheckedChange={(value) => onChange({ ...rule, channels: value === true ? [...new Set([...rule.channels, channel.id])] : rule.channels.filter((entry) => entry !== channel.id) })} />{channel.label}</label>
        ))}
        <span className="text-caption text-ink-3">{say("policies.moreChannels", "WhatsApp and Telegram appear when connected.")}</span>
      </div>
    </ToggleLine>
  );
}

/** The cancellation policy in words, as customers read it. */
export function policyWords(settings: AppointmentSettings, say: Say): string {
  const after = settings.lateCancel.action === "keep_deposit" ? say("policies.wordsKeep", "the deposit is kept") : settings.lateCancel.action === "fee" ? say("policies.wordsFee", "a fee of {fee} is charged", { fee: settings.lateCancel.fee }) : say("policies.wordsNothing", "nothing is charged");
  return say("policies.words", "Cancel free until {n} hours before. After that {after}.", { n: settings.freeCancelHours, after });
}

/**
 * SV4 Policies and reminders (A4, 760 column, one sticky save bar): the booking window, cancellation and no-show, deposits,
 * reschedule requests, the waiting list and the messages, kept as the `appointments` Settings section. Needs `appointments.settings`.
 */
export function PoliciesPage() {
  const say = useSay();
  const { settings, setSettings, failed, load, save, saving, dirty } = useAppointmentSettings(say);
  const patch = (value: Partial<AppointmentSettings>) => setSettings((current) => (current ? { ...current, ...value } : current));
  return (
    <PageShell width="form" data-testid="appointments-policies">
      <PageHeader title={say("policies.title", "Policies and reminders")} description={say("policies.description", "The rules every appointment follows.")} />
      {failed ? <EmptyState kind="error" title={failed} onRetry={load} retryLabel={say("common.retry", "Retry")} /> : !settings ? <Loading /> : (
        <>
          <Card><CardHeader><CardTitle>{say("policies.window", "Booking window")}</CardTitle></CardHeader><CardContent className="grid gap-4 sm:grid-cols-3">
            <NumberField id="p-min" label={say("policies.minNoticeLabel", "Book at least")} suffix={say("policies.hoursAhead", "hours ahead")} value={settings.minNoticeHours} {...APPOINTMENT_BOUNDS.minNoticeHours} onChange={(value) => patch({ minNoticeHours: value })} />
            <NumberField id="p-max" label={say("policies.maxAheadLabel", "Book up to")} suffix={say("policies.daysAhead", "days ahead")} value={settings.maxAheadDays} {...APPOINTMENT_BOUNDS.maxAheadDays} onChange={(value) => patch({ maxAheadDays: value })} />
            <div className="space-y-1.5"><Label htmlFor="p-step">{say("policies.step", "Time step on the booking page")}</Label><NativeSelect id="p-step" value={settings.stepMinutes} onChange={(event) => patch({ stepMinutes: Number(event.target.value) })}>{[5, 10, 15, 20, 30, 60].map((minutes) => <option key={minutes} value={minutes}>{minutes} min</option>)}</NativeSelect></div>
          </CardContent></Card>

          <Card><CardHeader><CardTitle>{say("policies.cancellation", "Cancellation and no-show")}</CardTitle></CardHeader><CardContent className="space-y-5">
            <NumberField id="p-free" label={say("policies.freeCancelLabel", "Free cancellation until")} suffix={say("policies.hoursBefore", "hours before")} value={settings.freeCancelHours} {...APPOINTMENT_BOUNDS.freeCancelHours} onChange={(value) => patch({ freeCancelHours: value })} />
            <LateChoice label={say("policies.late", "Late cancellation")} value={settings.lateCancel} onChange={(value) => patch({ lateCancel: value })} say={say} />
            <LateChoice label={say("policies.noShow", "No-show")} value={settings.noShow} onChange={(value) => patch({ noShow: value })} say={say} />
            <p className="rounded-field bg-subtle p-3 text-body text-ink-2" data-testid="policy-words">{policyWords(settings, say)}</p>
          </CardContent></Card>

          <Card><CardHeader><CardTitle>{say("policies.deposits", "Deposits")}</CardTitle></CardHeader><CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5"><Label htmlFor="p-dep">{say("policies.defaultDeposit", "Default for online appointments")}</Label><NativeSelect id="p-dep" value={settings.defaultDepositKind} onChange={(event) => patch({ defaultDepositKind: event.target.value as AppointmentSettings["defaultDepositKind"] })}><option value="none">{say("service.none", "None")}</option><option value="fixed">{say("service.fixed", "Fixed")}</option><option value="percent">{say("service.percent", "Percent")}</option></NativeSelect></div>
              {settings.defaultDepositKind !== "none" ? <NumberField id="p-depv" label={settings.defaultDepositKind === "percent" ? say("policies.depositPercent", "Percent") : say("policies.depositAmount", "Amount")} value={settings.defaultDepositValue ?? 0} min={0} max={settings.defaultDepositKind === "percent" ? 100 : 1_000_000_000} onChange={(value) => patch({ defaultDepositValue: value })} /> : null}
            </div>
            <ToggleLine title={say("policies.noDepositPackage", "No deposit for package holders")} checked={settings.noDepositForPackageHolders} onChange={(value) => patch({ noDepositForPackageHolders: value })} />
            <NumberField id="p-release" label={say("policies.release", "Release an unpaid online deposit after")} value={settings.unpaidDepositReleaseMinutes} {...APPOINTMENT_BOUNDS.unpaidDepositReleaseMinutes} suffix={say("policies.minutes", "minutes")} onChange={(value) => patch({ unpaidDepositReleaseMinutes: value })} />
          </CardContent></Card>

          <Card><CardHeader><CardTitle>{say("policies.requests", "Reschedule requests")}</CardTitle></CardHeader><CardContent className="space-y-4">
            <ToggleLine title={say("policies.requestsOn", "Customers can ask for another time")} checked={settings.requestsEnabled} onChange={(value) => patch({ requestsEnabled: value })}>
              <NumberField id="p-ans" label={say("policies.answerLabel", "Answer within")} suffix={say("policies.answerHours", "hours, or the request expires")} value={settings.requestAnswerHours} {...APPOINTMENT_BOUNDS.requestAnswerHours} onChange={(value) => patch({ requestAnswerHours: value })} />
            </ToggleLine>
          </CardContent></Card>

          <Card><CardHeader><CardTitle>{say("policies.waitlist", "Waiting list")}</CardTitle></CardHeader><CardContent className="space-y-4">
            <ToggleLine title={say("policies.waitlistOn", "Offer freed times to the waiting list")} checked={settings.waitlistEnabled} onChange={(value) => patch({ waitlistEnabled: value })}>
              <NumberField id="p-hold" label={say("policies.holdLabel", "Hold an offered time for")} suffix={say("policies.minutes", "minutes")} value={settings.waitlistHoldMinutes} {...APPOINTMENT_BOUNDS.waitlistHoldMinutes} onChange={(value) => patch({ waitlistHoldMinutes: value })} />
            </ToggleLine>
          </CardContent></Card>

          <Card><CardHeader><CardTitle>{say("policies.messages", "Messages")}</CardTitle></CardHeader><CardContent className="space-y-5">
            <MessageLine title={say("policies.confirmation", "Confirmation when booked")} rule={settings.confirmation} onChange={(rule) => patch({ confirmation: rule })} say={say} />
            <MessageLine title={say("policies.reminder24", "Reminder 24 hours before")} rule={settings.reminder24} onChange={(rule) => patch({ reminder24: rule })} say={say} />
            <MessageLine title={say("policies.reminder2", "Reminder 2 hours before")} rule={settings.reminder2} onChange={(rule) => patch({ reminder2: rule })} say={say} />
            <MessageLine title={say("policies.moved", "Tell the customer when an appointment moves")} rule={settings.moved} onChange={(rule) => patch({ moved: rule })} say={say} />
          </CardContent></Card>
          <SaveBar dirty={dirty} saving={saving} onSave={() => void save()} onDiscard={load} say={say} />
        </>
      )}
    </PageShell>
  );
}

/**
 * SV5 Booking page (A4, per branch): turn on a branch's public page and choose what customers see: the link to share, the intro,
 * prices and staff choice, the details asked, and who can book. Needs `appointments.settings`.
 */
export function BookingPageSettings({ handle }: { handle: string }) {
  const say = useSay();
  const { settings, setSettings, failed, load, save, saving, dirty } = useAppointmentSettings(say);
  const [branches, setBranches] = useState<Array<{ id: string; name: string }>>([]);
  const [branchId, setBranchId] = useState("");
  useEffect(() => {
    listBranches().then((rows) => { setBranches(rows); setBranchId((current) => current || rows[0]?.id || ""); }).catch(() => setBranches([]));
  }, []);
  const page: BookingPageSettings = { ...DEFAULT_BOOKING_PAGE, ...(settings?.bookingPages?.[branchId] ?? {}) };
  const set = (value: Partial<BookingPageSettings>) => setSettings((current) => (current ? { ...current, bookingPages: { ...current.bookingPages, [branchId]: { ...DEFAULT_BOOKING_PAGE, ...(current.bookingPages[branchId] ?? {}), ...value } } } : current));
  const branch = branches.find((entry) => entry.id === branchId);
  const link = typeof window === "undefined" ? "" : `${window.location.origin}/${handle}/book?location=${branchId}`;
  return (
    <PageShell width="form" data-testid="appointments-booking-page">
      <PageHeader title={say("bookingPage.title", "Booking page")} description={say("bookingPage.description", "The page where customers book online.")} secondary={[page.enabled ? <Button key="preview" variant="outline" asChild><a href={link} target="_blank" rel="noreferrer">{say("bookingPage.preview", "Preview")}</a></Button> : undefined]} />
      {branches.length > 1 ? <NativeSelect className="w-60" aria-label={say("calendar.branch", "Branch")} value={branchId} onChange={(event) => setBranchId(event.target.value)}>{branches.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</NativeSelect> : null}
      {failed ? <EmptyState kind="error" title={failed} onRetry={load} retryLabel={say("common.retry", "Retry")} /> : !settings ? <Loading /> : (
        <>
          <Card><CardHeader><CardTitle className="flex items-center gap-2"><Globe className="size-4" aria-hidden />{say("bookingPage.title", "Booking page")}</CardTitle></CardHeader><CardContent className="space-y-4">
            <ToggleLine title={say("bookingPage.take", "Take appointments online")} checked={page.enabled} onChange={(value) => set({ enabled: value })} />
            {page.enabled ? (
              <div className="flex items-center gap-2"><Input readOnly className="font-mono text-small" value={link} aria-label={say("bookingPage.link", "Booking page link")} /><Button variant="outline" size="icon" aria-label={say("bookingPage.copy", "Copy link")} onClick={() => navigator.clipboard?.writeText(link).then(() => toast.success(say("bookingPage.copied", "Link copied")))}><Copy className="size-4" aria-hidden /></Button></div>
            ) : <p className="text-small text-ink-2">{say("bookingPage.off", "Customers cannot book online at {branch}.", { branch: branch?.name ?? "" })}</p>}
          </CardContent></Card>
          {page.enabled ? (
            <>
              <Card><CardHeader><CardTitle>{say("bookingPage.see", "What customers see")}</CardTitle></CardHeader><CardContent className="space-y-4">
                <div className="space-y-1.5"><Label htmlFor="bp-intro">{say("bookingPage.intro", "Intro")}</Label><Textarea id="bp-intro" rows={3} maxLength={APPOINTMENT_BOUNDS.intro} value={page.intro} onChange={(event) => set({ intro: event.target.value })} /><p className="text-caption text-ink-3">{page.intro.length}/{APPOINTMENT_BOUNDS.intro}</p></div>
                <ToggleLine title={say("bookingPage.prices", "Show prices")} checked={page.showPrices} onChange={(value) => set({ showPrices: value })} />
                <ToggleLine title={say("bookingPage.chooseWho", "Let customers choose who")} checked={page.chooseStaff} onChange={(value) => set({ chooseStaff: value })} />
                <ToggleLine title={say("bookingPage.photos", "Show staff photos")} checked={page.showStaffPhotos} onChange={(value) => set({ showStaffPhotos: value })} />
              </CardContent></Card>
              <Card><CardHeader><CardTitle>{say("bookingPage.details", "Details we ask for")}</CardTitle></CardHeader><CardContent className="grid gap-4 sm:grid-cols-3">
                <div className="space-y-1.5"><Label>{say("create.phone", "Phone")}</Label><p className="text-small text-ink-2">{say("bookingPage.required", "Required")}</p></div>
                <div className="space-y-1.5"><Label htmlFor="bp-email">{say("create.email", "Email")}</Label><NativeSelect id="bp-email" value={page.email} onChange={(event) => set({ email: event.target.value as BookingPageSettings["email"] })}><option value="required">{say("bookingPage.required", "Required")}</option><option value="optional">{say("bookingPage.optional", "Optional")}</option><option value="hidden">{say("bookingPage.hidden", "Hidden")}</option></NativeSelect></div>
                <div className="space-y-1.5"><Label htmlFor="bp-note">{say("create.note", "Note")}</Label><NativeSelect id="bp-note" value={page.note} onChange={(event) => set({ note: event.target.value as BookingPageSettings["note"] })}><option value="optional">{say("bookingPage.optional", "Optional")}</option><option value="hidden">{say("bookingPage.hidden", "Hidden")}</option></NativeSelect></div>
              </CardContent></Card>
              <Card><CardHeader><CardTitle>{say("bookingPage.who", "Who can book")}</CardTitle></CardHeader><CardContent>
                <OptionCardGroup value={page.who} onValueChange={(value) => set({ who: value as BookingPageSettings["who"] })} className="gap-2">
                  <OptionCard value="anyone" title={say("bookingPage.anyone", "Anyone")} />
                  <OptionCard value="signed_in" title={say("bookingPage.signedIn", "Signed-in customers only")} />
                </OptionCardGroup>
              </CardContent></Card>
              <p className="text-small text-ink-2">{say("bookingPage.appearance", "Logo and colours come from Appearance")} · <Link className="underline underline-offset-4" href="/settings/appearance">{say("bookingPage.openAppearance", "Open Appearance")}</Link></p>
            </>
          ) : null}
          <SaveBar dirty={dirty} saving={saving} onSave={() => void save()} onDiscard={load} say={say} />
        </>
      )}
    </PageShell>
  );
}

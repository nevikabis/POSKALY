"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Mail } from "@/components/icons/i/mail";
import { Moon } from "@/components/icons/i/moon";
import { Send } from "@/components/icons/i/send";
import { Smartphone } from "@/components/icons/i/smartphone";
import { Ticket } from "@/components/icons/i/ticket";
import { Users } from "@/components/icons/i/users";
import { X } from "@/components/icons/i/x";
import { PageHeader } from "@/components/common/page-header";
// The segment builder's chips too (docs/CRM_PLAN.md §14 U5).
import { ChoiceChips as Chips, ChoiceField as Field } from "@/components/common/choice-chips";
import { Stepper } from "@/components/common/stepper";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toast-notification";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError, isKeptRefusal, refusalMessage } from "@/lib/api/client";
import { addDays, businessDay, dayStart } from "@/lib/dates/business-time";
import type { AudienceCount } from "@/lib/marketing/audience";
import type { WizardChipCounts, WizardOptions, WizardTemplate } from "@/lib/marketing/campaign-wizard";
import { CAMPAIGN_SKIP_REASONS, MESSAGE_CHANNELS, type MessageChannel } from "@/lib/marketing/marketing-values";
import type { SegmentRules } from "@/lib/marketing/segment-rules";
import { firstSendableAt, inQuietHours } from "@/lib/marketing/send-limits";
import { COUPON_BLANKS, emailParagraphs, fillTemplate } from "@/lib/marketing/template-catalog";
import { measureSmsText } from "@/lib/sms/sms-text";
import { cn } from "@/lib/utils";
import { useCampaignLabels } from "./campaign-labels";

/**
 * Marketing → Campaigns → New campaign (docs/CRM_PLAN.md §4.6, P16): five
 * steps, with a live count beside them.
 *
 * 1. Who: tiers, groups, tags, a branch, who agreed on which channel, a saved
 *    segment, or the customers picked on the list; all ANDed. Or everyone,
 *    the first chip, alone. Each chip says how many it stands for.
 * 2. How: SMS, email or both (someone who agreed to both gets both).
 * 3. What: an offer template, its preview and "Send me a test".
 * 4. Review: who it goes to on each channel and who is left out, why,
 *    and about how many texts that is (no prices: they differ by country and
 *    SMS company).
 * 5. When: now or at a date and time on the business's clock, warned when it
 *    falls in the quiet hours. Over 50 people it asks again, over 500 the
 *    count must be typed.
 *
 * Nothing is saved until the last button: then a draft is made and started
 * or scheduled at once; a refusal (SMS switched off meanwhile) keeps the
 * draft, and the next try updates it rather than making another.
 */

/** More than this many people: a second confirmation (P16d). */
export const CONFIRM_OVER = 50;
/** More than this many: the count must be typed (P16d). */
export const TYPE_COUNT_OVER = 500;

/** How long typing settles before the live count asks again. */
const COUNT_DELAY_MS = 400;

const STEPS = ["who", "how", "what", "count", "when"] as const;
type Step = (typeof STEPS)[number];

/** The wizard's filters: a few of the segment rules (§4.6 step 1). */
type WizardRules = Pick<SegmentRules, "tiers" | "groupIds" | "tags" | "boughtAtLocationIds" | "createdLocationIds" | "smsConsent" | "emailConsent">;

export interface WizardFilterOptions {
  loyaltyEnabled: boolean;
  /** Tier names, lowest first; none while loyalty is off. */
  tiers: string[];
  groups: { id: string; name: string }[];
  tags: string[];
  branches: { id: string; name: string }[];
  /** "Bought at" for a sales reader; else "added at" (P11). */
  branchRule: "boughtAt" | "createdAt";
  /** How many customers each chip stands for on its own (docs/CRM_PLAN.md §14 U10). */
  counts?: WizardChipCounts;
}

interface AudienceState {
  everyone: boolean;
  rules: WizardRules;
  segmentId: string | null;
  picked: { id: string; name: string }[];
}

/** The audience as the API takes it; null: nothing chosen yet. */
export function audienceBody(state: AudienceState): Record<string, unknown> | null {
  const rules = Object.fromEntries(Object.entries(state.rules).filter(([, value]) => Array.isArray(value) && value.length > 0));
  const out: Record<string, unknown> = {};
  if (Object.keys(rules).length > 0) out.rules = rules;
  if (state.segmentId) out.segmentId = state.segmentId;
  if (state.picked.length > 0) out.customerIds = state.picked.map((customer) => customer.id);
  if (Object.keys(out).length === 0) return state.everyone ? { everyone: true } : null;
  return out;
}

/** Digits typed in any script (০১২, ٠١٢, 012) read as a number; NaN when none. */
const DIGIT_ZEROS = [0x30, 0x660, 0x6f0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66, 0xe50, 0xed0, 0x1040, 0x17e0, 0xff10];
export function typedNumber(text: string): number {
  let digits = "";
  for (const char of text) {
    const code = char.codePointAt(0)!;
    const zero = DIGIT_ZEROS.find((start) => code >= start && code <= start + 9);
    if (zero !== undefined) digits += String(code - zero);
  }
  return digits ? Number(digits) : Number.NaN;
}

/** What a per-person code looks like in the preview: made for nobody (each recipient's is made when theirs goes). */
export const SAMPLE_PERSONAL_CODE = "K7MP2QX9RT";

type WizardCoupon = WizardOptions["coupons"]["choices"][number];

/** The coupon blanks as the preview fills them: the shared code or a sample of each person's own. */
export function couponPreviewValues(coupon: WizardCoupon | null, perPerson: boolean): Record<string, string> {
  if (!coupon) return {};
  return { coupon_code: perPerson || !coupon.code ? SAMPLE_PERSONAL_CODE : coupon.code, coupon_value: coupon.value, coupon_ends: coupon.ends };
}

/** A template's sample words with the coupon blanks filled, the text measured again. */
export function previewWithCoupon(template: WizardTemplate, values: Record<string, string>): WizardTemplate {
  if (Object.keys(values).length === 0) return template;
  const sms = template.sms ? fillTemplate(template.sms.text, values) : null;
  return {
    ...template,
    sms: sms !== null ? { text: sms, measure: measureSmsText(sms) } : null,
    email: template.email
      ? {
          subject: fillTemplate(template.email.subject, values),
          paragraphs: template.email.paragraphs.flatMap((paragraph) => emailParagraphs(fillTemplate(paragraph, values))),
          button: template.email.button ? { ...template.email.button, label: fillTemplate(template.email.button.label, values) } : null,
        }
      : null,
  };
}

/**
 * Why the picked coupon cannot go with the template on these channels, as
 * the server would refuse it (lib/marketing/campaign-coupons.ts); null: it can.
 */
export function couponProblem(
  template: WizardTemplate | null,
  channels: readonly MessageChannel[],
  coupon: WizardCoupon | null,
  perPerson: boolean,
): "needsCoupon" | "needsCodeBlank" | "needsEnd" | null {
  if (!template) return null;
  const used = new Set(channels.flatMap((channel) => (template.couponFields?.[channel] ?? [])));
  if (!coupon) return used.size > 0 ? "needsCoupon" : null;
  if ((perPerson || !coupon.code) && channels.some((channel) => !(template.couponFields?.[channel] ?? []).includes("coupon_code"))) return "needsCodeBlank";
  if (used.has("coupon_ends") && !coupon.hasEnd) return "needsEnd";
  return null;
}

/** The instant `day` at `time` reads on the business's clock. */
export function businessInstant(day: string, time: string, timeZone: string): Date | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !match) return null;
  return new Date(dayStart(day, timeZone).getTime() + (Number(match[1]) * 60 + Number(match[2])) * 60_000);
}

function Notice({ tone = "amber", icon, children, testId }: { tone?: "amber" | "muted"; icon?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <p
      className={cn(
        "flex items-start gap-2 rounded-md border px-3 py-2 text-sm",
        tone === "amber" ? "border-status-warning/40 bg-status-warning/10 text-status-warning-ink" : "bg-muted/50 text-muted-foreground",
      )}
      data-testid={testId}
    >
      {icon ?? <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />}
      <span>{children}</span>
    </p>
  );
}

type Counted = { state: "idle" | "loading" | "done" | "error"; count?: AudienceCount; message?: string };

export function CampaignWizard({
  options,
  filters,
  initialSegmentId = null,
  canManageTemplates,
}: {
  options: WizardOptions;
  filters: WizardFilterOptions;
  initialSegmentId?: string | null;
  canManageTemplates: boolean;
}) {
  const { tSafe, skipReason, channel: channelName } = useCampaignLabels();
  const format = useFormatter();
  const router = useRouter();
  const tz = options.timeZone;
  // The clock the warnings read, moved on every half minute.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const today = businessDay(now, tz);

  const [step, setStep] = useState<Step>("who");
  const [audience, setAudience] = useState<AudienceState>({ everyone: false, rules: {}, segmentId: initialSegmentId, picked: options.picked });
  const [channels, setChannels] = useState<MessageChannel[]>(() => {
    const ready = MESSAGE_CHANNELS.filter((value) => (value === "sms" ? options.channels.sms.ready && !options.channels.sms.optOutMissing : options.channels.email.ready));
    return ready.length > 0 ? ready : ["sms"];
  });
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [couponId, setCouponId] = useState<string | null>(null);
  const [perPerson, setPerPerson] = useState(false);
  const [name, setName] = useState("");
  const [when, setWhen] = useState<"now" | "later">("now");
  const [day, setDay] = useState(() => addDays(today, 1));
  const [time, setTime] = useState("10:00");
  const [counted, setCounted] = useState<Counted>({ state: "idle" });
  const [testing, setTesting] = useState(false);
  const [testResults, setTestResults] = useState<{ channel: MessageChannel; status: string; to: string | null; reason?: string }[] | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [createKey, setCreateKey] = useState(() => `campaign-${crypto.randomUUID()}`);

  const body = audienceBody(audience);
  const countKey = body && channels.length > 0 ? JSON.stringify({ audience: body, channels }) : null;
  // A coupon kept for one campaign's customers cannot go in a new one.
  const couponList = options.coupons.choices.filter((entry) => entry.forCampaignId === null);
  const coupon = couponList.find((entry) => entry.id === couponId) ?? null;
  // A coupon with no shared code only has per-person codes.
  const separateCodes = coupon !== null && (perPerson || !coupon.code);
  const picked: WizardTemplate | null = options.templates.find((entry) => entry.id === templateId) ?? null;
  const template = picked ? previewWithCoupon(picked, couponPreviewValues(coupon, separateCodes)) : null;
  const couponIssue = couponProblem(picked, channels, coupon, separateCodes);
  const couponBody = coupon ? { couponId: coupon.id, perPerson: separateCodes } : null;
  const n = (value: number) => format.number(value);

  // The live count, asked again once the choices settle.
  useEffect(() => {
    if (!countKey) {
      setCounted({ state: "idle" });
      return;
    }
    let stale = false;
    setCounted((current) => ({ ...current, state: "loading" }));
    const timer = setTimeout(() => {
      apiClient
        .post<{ count: AudienceCount }>("/api/marketing/campaigns/count", JSON.parse(countKey))
        .then((result) => {
          if (!stale) setCounted({ state: "done", count: result.count });
        })
        .catch((error) => {
          if (!stale) setCounted({ state: "error", message: describeApiError(error, tSafe("marketing.campaigns.wizard.countFailed", "Could not count")) });
        });
    }, COUNT_DELAY_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [countKey, tSafe]);

  // A template that lacks a chosen channel's words is no longer chosen.
  useEffect(() => {
    if (picked && channels.some((value) => (value === "sms" ? !picked.sms : !picked.email))) setTemplateId(null);
  }, [channels, picked]);

  const count = counted.state === "done" ? counted.count! : null;
  const reached = count?.reached ?? 0;
  const smsSend = count?.channels.sms?.send ?? 0;
  const smsParts = template?.sms ? smsSend * template.sms.measure.segments : 0;

  const scheduledAt = when === "later" ? businessInstant(day, time, tz) : null;
  const goesAt = when === "now" ? now : scheduledAt;
  const quiet = goesAt ? inQuietHours(goesAt, tz, options.quietHours) : false;
  const startsAt = goesAt && quiet ? firstSendableAt(goesAt, tz, options.quietHours) : null;
  const past = when === "later" && scheduledAt !== null && scheduledAt.getTime() < now.getTime();
  const clock = (date: Date) => format.dateTime(date, { dateStyle: "medium", timeStyle: "short", timeZone: tz });

  const setRule = <K extends keyof WizardRules>(key: K, value: WizardRules[K]) =>
    setAudience((current) => ({ ...current, everyone: false, rules: { ...current.rules, [key]: value } }));

  const channelReady = (value: MessageChannel) => (value === "sms" ? options.channels.sms.ready && !options.channels.sms.optOutMissing : options.channels.email.ready);

  const canLeave: Record<Step, boolean> = {
    who: body !== null,
    how: channels.length > 0 && channels.every(channelReady),
    what: template !== null && couponIssue === null,
    count: count !== null && reached > 0,
    when: name.trim().length > 0 && (when === "now" || (scheduledAt !== null && !past)),
  };
  const index = STEPS.indexOf(step);
  const go = (to: Step) => {
    if (to === "when" && !name.trim() && template) {
      setName(`${template.name} · ${format.dateTime(goesAt ?? now, { dateStyle: "medium", timeZone: tz })}`);
    }
    setStep(to);
  };

  const sendTest = async () => {
    if (!templateId) return;
    setTesting(true);
    setTestResults(null);
    try {
      const data = await apiClient.post<{ results: NonNullable<typeof testResults> }>(
        "/api/marketing/campaigns/test",
        { templateId, channels, ...(couponBody ? { coupon: couponBody } : {}) },
        { headers: { "Idempotency-Key": `campaign-test-${crypto.randomUUID()}` } },
      );
      setTestResults(data.results);
    } catch (error) {
      toast.error(refusalMessage(error) ?? describeApiError(error, tSafe("marketing.campaigns.wizard.testFailed", "The test was not sent")));
    } finally {
      setTesting(false);
    }
  };

  const submit = async () => {
    if (!body || !templateId) return;
    setBusy(true);
    try {
      const fields = { name: name.trim(), channels, templateId, audience: body, ...(couponBody ? { coupon: couponBody } : {}) };
      let id = draftId;
      if (id) {
        // A coupon taken off since the last try is taken off the draft too.
        await apiClient.patch(`/api/marketing/campaigns/${id}`, { ...fields, coupon: couponBody }, { headers: { "Idempotency-Key": `campaign-edit-${crypto.randomUUID()}` } });
      } else {
        try {
          const created = await apiClient.post<{ campaign: { id: string } }>("/api/marketing/campaigns", fields, { headers: { "Idempotency-Key": createKey } });
          id = created.campaign.id;
          setDraftId(id);
          setCreateKey(`campaign-${crypto.randomUUID()}`);
        } catch (error) {
          if (isKeptRefusal(error)) setCreateKey(`campaign-${crypto.randomUUID()}`);
          throw error;
        }
      }
      const headers = { "Idempotency-Key": `campaign-go-${crypto.randomUUID()}` };
      if (when === "now") {
        const result = await apiClient.post<{ startsAt: string; sending: boolean }>(`/api/marketing/campaigns/${id}/start`, undefined, { headers });
        toast.success(
          result.sending
            ? tSafe("marketing.campaigns.wizard.started", "Sending has started")
            : tSafe("marketing.campaigns.wizard.startsLater", "Quiet hours: it starts {when}", { when: clock(new Date(result.startsAt)) }),
        );
      } else {
        const result = await apiClient.post<{ startsAt: string }>(`/api/marketing/campaigns/${id}/schedule`, { scheduledAt: scheduledAt!.toISOString() }, { headers });
        toast.success(tSafe("marketing.campaigns.wizard.scheduled", "Scheduled: it starts {when}", { when: clock(new Date(result.startsAt)) }));
      }
      setConfirming(false);
      router.push(`/marketing/campaigns/${id}`);
    } catch (error) {
      toast.error(refusalMessage(error) ?? describeApiError(error, tSafe("marketing.campaigns.wizard.failed", "The campaign was not sent")));
    } finally {
      setBusy(false);
    }
  };

  const confirmOrSubmit = () => {
    if (reached > CONFIRM_OVER) {
      setTyped("");
      setConfirming(true);
    } else void submit();
  };
  const typedOk = reached <= TYPE_COUNT_OVER || typedNumber(typed) === reached;

  const stepTitle: Record<Step, string> = {
    who: tSafe("marketing.campaigns.wizard.steps.who", "Who"),
    how: tSafe("marketing.campaigns.wizard.steps.how", "How"),
    what: tSafe("marketing.campaigns.wizard.steps.what", "What"),
    count: tSafe("marketing.campaigns.wizard.steps.count", "Review"),
    when: tSafe("marketing.campaigns.wizard.steps.when", "When"),
  };

  const consentChoices = (["sms", "email"] as const).map((value) => ({ value, label: channelName(value) }));
  const consentPicked = [...(audience.rules.smsConsent ? (["sms"] as const) : []), ...(audience.rules.emailConsent ? (["email"] as const) : [])];

  // Each chip's number, worded for the page's language; none when the page sent no counts.
  const chipCounts = (numbers: Record<string, number> | undefined) =>
    numbers ? Object.fromEntries(Object.entries(numbers).map(([key, value]) => [key, n(value)])) : undefined;
  const total = filters.counts?.total;

  const live = (
    <p className="flex items-center gap-2 text-sm" aria-live="polite" data-testid="campaign-live-count">
      <Users className="text-muted-foreground size-4 shrink-0" aria-hidden />
      {!body ? (
        <span className="text-muted-foreground">
          {tSafe("marketing.campaigns.wizard.chooseWho", "Choose who it goes to")}
          {total !== undefined ? (
            <span className="block text-xs" data-testid="campaign-total">
              {tSafe("marketing.campaigns.wizard.totalCustomers", "{count} customers in all", { count: n(total) })}
            </span>
          ) : null}
        </span>
      ) : counted.state === "done" ? (
        <span>
          <span className="font-medium">{tSafe("marketing.campaigns.wizard.matched", "{count} customers", { count: n(count!.customers) })}</span>
          <span className="text-muted-foreground">
            {" · "}
            {tSafe("marketing.campaigns.wizard.reached", "{count} can get it", { count: n(count!.reached) })}
          </span>
        </span>
      ) : counted.state === "error" ? (
        <span className="text-status-danger-ink">{counted.message}</span>
      ) : (
        <Loader2 className="size-4 animate-spin" aria-label={tSafe("marketing.campaigns.wizard.counting", "Counting")} />
      )}
    </p>
  );

  return (
    <div className="space-y-6" data-testid="campaign-wizard">
      {/* The way back is the breadcrumb, as on every page. */}
      <PageHeader title={tSafe("marketing.campaigns.new", "New campaign")} />

      <Stepper
        steps={STEPS.map((entry) => ({ id: entry, title: stepTitle[entry] }))}
        current={step}
        label={tSafe("marketing.campaigns.wizard.stepsLabel", "Steps")}
        // A step opens once every one before it is done.
        canReach={(_entry, position) => STEPS.slice(0, position).every((before) => canLeave[before])}
        disabled={busy}
        onSelect={go}
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="text-base">{stepTitle[step]}</CardTitle>
            <CardDescription>
              {
                {
                  who: tSafe("marketing.campaigns.wizard.whoHint", "Pick what they have in common. Everything you pick must hold. Offers go only to those who agreed to them; the count says who is left out."),
                  how: tSafe("marketing.campaigns.wizard.howHint", "Someone who agreed to both gets both."),
                  what: tSafe("marketing.campaigns.wizard.whatHint", "Choose one of your offers. You can send it to yourself first."),
                  count: tSafe("marketing.campaigns.wizard.countHint", "Who it goes to on each channel, and who is left out and why."),
                  when: tSafe("marketing.campaigns.wizard.whenHint", "Times are on the business's clock."),
                }[step]
              }
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-5">
            {step === "who" ? (
              <>
                {/* The widest choice first, as a chip like the rest (docs/CRM_PLAN.md §14 U11); it stands alone. */}
                <Field
                  label={tSafe("marketing.campaigns.wizard.everyoneLabel", "Everyone")}
                  hint={tSafe("marketing.campaigns.wizard.everyoneChipHint", "Only while nothing else is picked.")}
                >
                  <Chips
                    label={tSafe("marketing.campaigns.wizard.everyone", "Every customer")}
                    choices={[{ value: "everyone", label: tSafe("marketing.campaigns.wizard.everyone", "Every customer") }]}
                    value={audience.everyone && body?.everyone === true ? ["everyone"] : []}
                    disabled={body !== null && body.everyone !== true}
                    onChange={(next) => setAudience((current) => ({ ...current, everyone: next.length > 0 }))}
                    counts={total !== undefined ? { everyone: n(total) } : undefined}
                  />
                </Field>
                {audience.picked.length > 0 ? (
                  <Field label={tSafe("marketing.campaigns.wizard.picked", "Picked on the customer list ({count})", { count: audience.picked.length })}>
                    <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto" data-testid="campaign-picked">
                      {audience.picked.map((customer) => (
                        <Badge key={customer.id} variant="secondary" className="gap-1 font-normal">
                          {customer.name}
                          <Button
                            type="button"
                            variant="quiet"
                            size="icon-sm"
                            className="size-5"
                            aria-label={tSafe("marketing.campaigns.wizard.unpick", "Take {name} out", { name: customer.name })}
                            onClick={() => setAudience((current) => ({ ...current, picked: current.picked.filter((entry) => entry.id !== customer.id) }))}
                          >
                            <X className="size-3" aria-hidden />
                          </Button>
                        </Badge>
                      ))}
                    </div>
                  </Field>
                ) : null}
                {options.segments.length > 0 ? (
                  <Field label={tSafe("marketing.campaigns.wizard.segment", "Segment")}>
                    <Select
                      value={audience.segmentId ?? "none"}
                      onValueChange={(value) => setAudience((current) => ({ ...current, everyone: false, segmentId: value === "none" ? null : value }))}
                    >
                      <SelectTrigger className="w-full sm:w-80" aria-label={tSafe("marketing.campaigns.wizard.segment", "Segment")}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">{tSafe("marketing.campaigns.wizard.noSegment", "No segment")}</SelectItem>
                        {options.segments.map((segment) => (
                          <SelectItem key={segment.id} value={segment.id}>
                            {segment.count === null ? segment.name : `${segment.name} (${n(segment.count)})`}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                ) : null}
                {filters.tiers.length > 0 && filters.loyaltyEnabled ? (
                  <Field label={tSafe("marketing.campaigns.wizard.tiers", "Tier")}>
                    <Chips label={tSafe("marketing.campaigns.wizard.tiers", "Tier")} choices={filters.tiers.map((tier) => ({ value: tier, label: tier }))} value={audience.rules.tiers} onChange={(next) => setRule("tiers", next)} counts={chipCounts(filters.counts?.tiers)} />
                  </Field>
                ) : null}
                {filters.groups.length > 0 ? (
                  <Field label={tSafe("marketing.campaigns.wizard.groups", "Group")}>
                    <Chips label={tSafe("marketing.campaigns.wizard.groups", "Group")} choices={filters.groups.map((group) => ({ value: group.id, label: group.name }))} value={audience.rules.groupIds} onChange={(next) => setRule("groupIds", next)} counts={chipCounts(filters.counts?.groups)} />
                  </Field>
                ) : null}
                {filters.tags.length > 0 ? (
                  <Field label={tSafe("marketing.campaigns.wizard.tags", "Has any of these tags")}>
                    <div className="max-h-28 overflow-y-auto">
                      <Chips label={tSafe("marketing.campaigns.wizard.tags", "Has any of these tags")} choices={filters.tags.map((tag) => ({ value: tag, label: tag }))} value={audience.rules.tags} onChange={(next) => setRule("tags", next)} counts={chipCounts(filters.counts?.tags)} />
                    </div>
                  </Field>
                ) : null}
                {filters.branches.length > 1 ? (
                  <Field
                    label={
                      filters.branchRule === "boughtAt"
                        ? tSafe("marketing.campaigns.wizard.boughtAt", "Bought at")
                        : tSafe("marketing.campaigns.wizard.addedAt", "Added at")
                    }
                  >
                    <Chips
                      label={tSafe("marketing.campaigns.wizard.branch", "Branch")}
                      choices={filters.branches.map((branch) => ({ value: branch.id, label: branch.name }))}
                      value={filters.branchRule === "boughtAt" ? audience.rules.boughtAtLocationIds : audience.rules.createdLocationIds}
                      onChange={(next) => setRule(filters.branchRule === "boughtAt" ? "boughtAtLocationIds" : "createdLocationIds", next)}
                      counts={chipCounts(filters.counts?.branches)}
                    />
                  </Field>
                ) : null}
                <Field
                  label={tSafe("marketing.campaigns.wizard.agreedOn", "Agreed to offers by")}
                  hint={tSafe("marketing.campaigns.wizard.agreedOnHint", "Optional: only customers who agreed on this channel. Without it, those who did not agree are counted and left out.")}
                >
                  <Chips
                    label={tSafe("marketing.campaigns.wizard.agreedOn", "Agreed to offers by")}
                    choices={consentChoices}
                    value={consentPicked}
                    counts={chipCounts(filters.counts?.consent)}
                    onChange={(next) =>
                      setAudience((current) => ({
                        ...current,
                        everyone: false,
                        rules: {
                          ...current.rules,
                          smsConsent: next.includes("sms") ? ["subscribed"] : undefined,
                          emailConsent: next.includes("email") ? ["subscribed"] : undefined,
                        },
                      }))
                    }
                  />
                </Field>
              </>
            ) : null}

            {step === "how" ? (
              <div className="grid gap-3" data-testid="campaign-channels">
                {MESSAGE_CHANNELS.map((value) => {
                  const ready = channelReady(value);
                  const send = count?.channels[value]?.send;
                  return (
                    <label key={value} className={cn("flex items-start gap-3 rounded-lg border p-3", !ready && "opacity-70")}>
                      <Checkbox
                        checked={channels.includes(value)}
                        disabled={!ready}
                        onCheckedChange={(checked) =>
                          setChannels((current) => MESSAGE_CHANNELS.filter((entry) => (entry === value ? checked === true : current.includes(entry))))
                        }
                        aria-label={channelName(value)}
                      />
                      <span className="grid gap-0.5 text-sm">
                        <span className="flex items-center gap-1.5 font-medium">
                          {value === "sms" ? <Smartphone className="size-4" aria-hidden /> : <Mail className="size-4" aria-hidden />}
                          {channelName(value)}
                        </span>
                        {!ready ? (
                          <span className="text-status-warning-ink">
                            {value === "sms"
                              ? options.channels.sms.ready
                                ? tSafe("marketing.campaigns.wizard.optOutMissing", "Write the opt-out line in Settings → Marketing first: your SMS gateway cannot hear STOP replies.")
                                : tSafe("marketing.campaigns.wizard.smsNotReady", "SMS is not set up. Switch it on and send a test in Settings → SMS first.")
                              : tSafe("marketing.campaigns.wizard.emailNotReady", "Email is not set up. Set it up in Settings → Email first.")}
                          </span>
                        ) : send !== undefined && channels.includes(value) ? (
                          <span className="text-muted-foreground">{tSafe("marketing.campaigns.wizard.channelSend", "{count} would get it", { count: n(send) })}</span>
                        ) : null}
                      </span>
                    </label>
                  );
                })}
                {channels.includes("email") ? (
                  <Notice tone="muted">
                    {tSafe("marketing.campaigns.wizard.emailAdvice", "Sending many emails through an ordinary mailbox (such as Gmail) can get them blocked or sent to spam. For large lists, use a bulk email service in Settings → Email.")}
                  </Notice>
                ) : null}
              </div>
            ) : null}

            {step === "what" ? (
              options.templates.length === 0 ? (
                <div className="grid justify-items-center gap-3 rounded-md border border-dashed p-6 text-center text-sm" data-testid="campaign-no-templates">
                  <p>{tSafe("marketing.campaigns.wizard.noTemplates", "You have no offers to send yet. Write one in Templates first.")}</p>
                  {canManageTemplates ? (
                    <Button asChild variant="outline" size="sm">
                      <Link href="/marketing/templates">{tSafe("marketing.campaigns.wizard.toTemplates", "Open Templates")}</Link>
                    </Button>
                  ) : null}
                </div>
              ) : (
                <>
                  <div className="grid gap-2" role="radiogroup" aria-label={tSafe("marketing.campaigns.wizard.template", "Offer")}>
                    {options.templates.map((entry) => {
                      const missing = channels.filter((value) => (value === "sms" ? !entry.sms : !entry.email));
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          role="radio"
                          aria-checked={templateId === entry.id}
                          disabled={missing.length > 0}
                          onClick={() => {
                            setTemplateId(entry.id);
                            setTestResults(null);
                          }}
                          className={cn(
                            "flex items-center justify-between gap-3 rounded-lg border p-3 text-left text-sm transition-colors disabled:opacity-60",
                            templateId === entry.id ? "border-primary ring-primary ring-1" : "hover:bg-muted",
                          )}
                        >
                          <span className="font-medium">{entry.name}</span>
                          {missing.length > 0 ? (
                            <span className="text-muted-foreground text-xs">
                              {tSafe("marketing.campaigns.wizard.templateMissing", "No {channel} words", { channel: missing.map(channelName).join(", ") })}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                  {template ? (
                    <div className="grid gap-3 rounded-lg border p-4" data-testid="campaign-coupon">
                      <p className="flex items-center gap-1.5 text-sm font-medium">
                        <Ticket className="size-4" aria-hidden />
                        {tSafe("marketing.couponMessages.wizard.title", "Coupon")}
                      </p>
                      {!options.coupons.enabled ? (
                        <p className="text-muted-foreground text-sm">
                          {tSafe("marketing.couponMessages.wizard.off", "Coupons are switched off (Settings → Marketing). Switch them on to send a code with this offer.")}
                        </p>
                      ) : (
                        <>
                          <Field
                            label={tSafe("marketing.couponMessages.wizard.coupon", "Coupon in the message")}
                            hint={tSafe("marketing.couponMessages.wizard.couponHint", "Its code goes where the offer's words say {coupon_code}; {coupon_value} and {coupon_ends} say what it takes off and its last day.", COUPON_BLANKS)}
                          >
                            <Select
                              value={couponId ?? "none"}
                              onValueChange={(value) => {
                                setCouponId(value === "none" ? null : value);
                                setTestResults(null);
                              }}
                            >
                              <SelectTrigger className="w-full sm:w-80" aria-label={tSafe("marketing.couponMessages.wizard.coupon", "Coupon in the message")}>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="none">{tSafe("marketing.couponMessages.wizard.none", "No coupon")}</SelectItem>
                                {couponList.map((entry) => (
                                  <SelectItem key={entry.id} value={entry.id}>
                                    {entry.code
                                      ? `${entry.name} · ${entry.code} · ${entry.value}`
                                      : tSafe("marketing.couponMessages.wizard.choicePersonal", "{name} · own codes only · {value}", { name: entry.name, value: entry.value })}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </Field>
                          {couponList.length === 0 ? (
                            <p className="text-muted-foreground text-xs">{tSafe("marketing.couponMessages.wizard.noCoupons", "No coupon can be used now. Make one in Marketing → Coupons.")}</p>
                          ) : null}
                          {coupon ? (
                            <label className="flex items-start gap-2 text-sm">
                              <Checkbox
                                checked={separateCodes}
                                disabled={!coupon.code}
                                onCheckedChange={(checked) => {
                                  setPerPerson(checked === true);
                                  setTestResults(null);
                                }}
                                aria-label={tSafe("marketing.couponMessages.wizard.perPerson", "A separate code for each person")}
                                data-testid="campaign-coupon-per-person"
                              />
                              <span className="grid gap-0.5">
                                <span>{tSafe("marketing.couponMessages.wizard.perPerson", "A separate code for each person")}</span>
                                <span className="text-muted-foreground text-xs">
                                  {coupon.code
                                    ? tSafe("marketing.couponMessages.wizard.perPersonHint", "Each customer gets a code only they can use, made when their message goes. Without it, everyone gets {code}.", { code: coupon.code })
                                    : tSafe("marketing.couponMessages.wizard.perPersonOnly", "This coupon has no shared code: each customer gets a code of their own.")}
                                </span>
                              </span>
                            </label>
                          ) : null}
                        </>
                      )}
                      {couponIssue ? (
                        <Notice testId="campaign-coupon-problem">
                          {
                            {
                              needsCoupon: options.coupons.enabled
                                ? tSafe("marketing.couponMessages.wizard.needsCoupon", "This offer's words have a coupon blank such as {coupon_code}. Choose the coupon it carries, or choose another offer.", COUPON_BLANKS)
                                : tSafe("marketing.couponMessages.wizard.needsCouponOff", "This offer's words have a coupon blank such as {coupon_code}, and coupons are switched off. Choose another offer.", COUPON_BLANKS),
                              needsCodeBlank: tSafe("marketing.couponMessages.wizard.needsCodeBlank", "Each person's own code goes where the words say {coupon_code}, and this offer's words do not say it on every channel. Add it in Templates, or use the shared code.", COUPON_BLANKS),
                              needsEnd: tSafe("marketing.couponMessages.wizard.needsEnd", "The words say {coupon_ends}, but this coupon has no last day. Give it one in Marketing → Coupons, or choose another.", COUPON_BLANKS),
                            }[couponIssue]
                          }
                        </Notice>
                      ) : null}
                    </div>
                  ) : null}
                  {template ? (
                    <div className="bg-muted/40 grid gap-4 rounded-lg border p-4" data-testid="campaign-preview">
                      <p className="text-muted-foreground text-xs">{tSafe("marketing.campaigns.wizard.previewHint", "Preview for a sample customer, in the business's language")}</p>
                      {channels.includes("sms") && template.sms ? (
                        <div className="grid gap-1">
                          <div className="bg-background max-w-[20rem] rounded-2xl rounded-es-sm border px-3 py-2 text-sm whitespace-pre-wrap">{template.sms.text}</div>
                          <p className="text-muted-foreground text-xs">
                            {tSafe("marketing.campaigns.wizard.measure", "{characters} characters · {encoding} · {segments} SMS each", {
                              characters: n(template.sms.measure.characters),
                              encoding: template.sms.measure.encoding === "UCS-2" ? "Unicode" : "GSM-7",
                              segments: n(template.sms.measure.segments),
                            })}
                          </p>
                        </div>
                      ) : null}
                      {channels.includes("email") && template.email ? (
                        <div className="bg-background grid gap-2 rounded-md border p-3 text-sm">
                          <p className="font-medium">{template.email.subject}</p>
                          {template.email.paragraphs.map((paragraph, position) => (
                            <p key={position} className="text-muted-foreground">
                              {paragraph}
                            </p>
                          ))}
                          {template.email.button ? <span className="bg-primary text-primary-foreground w-fit rounded px-3 py-1 text-xs">{template.email.button.label}</span> : null}
                        </div>
                      ) : null}
                      <div className="grid gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Button type="button" variant="secondary" size="sm" disabled={testing} onClick={() => void sendTest()} data-testid="campaign-send-test">
                            {testing ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
                            {tSafe("marketing.campaigns.wizard.sendTest", "Send me a test")}
                          </Button>
                          <span className="text-muted-foreground text-xs">
                            {tSafe("marketing.campaigns.wizard.testTo", "To your own {where}. Not counted in any limit.", {
                              where: [channels.includes("sms") ? (options.me.phone ?? tSafe("marketing.campaigns.wizard.noPhone", "phone (none on your profile)")) : null, channels.includes("email") ? (options.me.email ?? tSafe("marketing.campaigns.wizard.noEmail", "email (none on your profile)")) : null]
                                .filter(Boolean)
                                .join(" · "),
                            })}
                          </span>
                        </div>
                        {testResults ? (
                          <ul className="grid gap-1 text-sm" data-testid="campaign-test-results">
                            {testResults.map((result) => (
                              <li key={result.channel} className={result.status === "refused" || result.status === "failed" ? "text-status-danger-ink" : "text-status-success-ink"}>
                                {result.status === "refused" || result.status === "failed"
                                  ? tSafe("marketing.campaigns.wizard.testRefused", "{channel}: not sent ({reason})", {
                                      channel: channelName(result.channel),
                                      reason:
                                        result.reason === "no_address"
                                          ? tSafe("marketing.campaigns.wizard.testNoAddress", "add your own number or email on your profile")
                                          : (result.reason ?? result.status),
                                    })
                                  : tSafe("marketing.campaigns.wizard.testSent", "{channel}: sent to {to}", { channel: channelName(result.channel), to: result.to ?? "" })}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </>
              )
            ) : null}

            {step === "count" ? (
              !count ? (
                live
              ) : (
                <div className="grid gap-4" data-testid="campaign-count">
                  <p className="text-sm">
                    {tSafe("marketing.campaigns.wizard.countLead", "{matched} customers chosen; {reached} will get it.", { matched: n(count.customers), reached: n(count.reached) })}
                  </p>
                  {channels.map((value) => {
                    const entry = count.channels[value];
                    if (!entry) return null;
                    const reasons = CAMPAIGN_SKIP_REASONS.filter((reason) => (entry.skipped[reason] ?? 0) > 0);
                    return (
                      <div key={value} className="grid gap-1.5 rounded-lg border p-3 text-sm" data-testid={`campaign-count-${value}`}>
                        <p className="flex items-center gap-1.5 font-medium">
                          {value === "sms" ? <Smartphone className="size-4" aria-hidden /> : <Mail className="size-4" aria-hidden />}
                          {tSafe("marketing.campaigns.wizard.channelLine", "{channel}: {count} people", { channel: channelName(value), count: n(entry.send) })}
                        </p>
                        {reasons.length > 0 ? (
                          <ul className="text-muted-foreground grid gap-0.5 ps-6">
                            {reasons.map((reason) => (
                              <li key={reason}>
                                {tSafe("marketing.campaigns.wizard.leftOut", "{count} left out: {reason}", { count: n(entry.skipped[reason] ?? 0), reason: skipReason(reason) })}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-muted-foreground ps-6">{tSafe("marketing.campaigns.skipped.none", "Nobody was left out.")}</p>
                        )}
                        {value === "sms" && template?.sms && entry.send > 0 ? (
                          <p className="ps-6" data-testid="campaign-sms-estimate">
                            {tSafe("marketing.campaigns.wizard.smsEstimate", "About {parts} SMS ({encoding}, {segments} parts each)", {
                              parts: n(smsParts),
                              encoding: template.sms.measure.encoding === "UCS-2" ? "Unicode" : "GSM-7",
                              segments: n(template.sms.measure.segments),
                            })}
                          </p>
                        ) : null}
                      </div>
                    );
                  })}
                  {channels.includes("sms") && options.channels.sms.textsLeftToday !== null && smsSend > options.channels.sms.textsLeftToday ? (
                    <Notice testId="campaign-daily-cap">
                      {tSafe("marketing.campaigns.wizard.dailyCap", "Only {left} more offer texts may go today (Settings → Marketing). It pauses there and goes on tomorrow morning.", {
                        left: n(options.channels.sms.textsLeftToday),
                      })}
                    </Notice>
                  ) : null}
                  {reached === 0 ? <Notice>{tSafe("marketing.campaigns.wizard.nobody", "Nobody would get it. Choose other customers or another channel.")}</Notice> : null}
                  <p className="text-muted-foreground text-xs">
                    {tSafe("marketing.campaigns.wizard.noCost", "No price is shown: SMS prices differ by country and SMS company. The count may change a little until it starts.")}
                  </p>
                </div>
              )
            ) : null}

            {step === "when" ? (
              <div className="grid gap-4">
                <div className="grid gap-1.5">
                  <Label htmlFor="campaign-name" required>{tSafe("marketing.campaigns.wizard.name", "Campaign name")}</Label>
                  <Input id="campaign-name" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
                </div>
                <div className="grid gap-2" role="radiogroup" aria-label={stepTitle.when}>
                  {(["now", "later"] as const).map((value) => (
                    <label key={value} className="flex items-center gap-2 text-sm">
                      <input type="radio" name="campaign-when" value={value} checked={when === value} onChange={() => setWhen(value)} className="accent-primary" />
                      {value === "now" ? tSafe("marketing.campaigns.wizard.now", "Send now") : tSafe("marketing.campaigns.wizard.later", "At a date and time")}
                    </label>
                  ))}
                </div>
                {when === "later" ? (
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="grid gap-1.5">
                      <Label htmlFor="campaign-day" required>{tSafe("marketing.campaigns.wizard.day", "Date")}</Label>
                      <DateField id="campaign-day" value={day} onChange={setDay} disableBefore={dayStart(today, tz)} />
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor="campaign-time" required>{tSafe("marketing.campaigns.wizard.time", "Time")}</Label>
                      <Input id="campaign-time" type="time" className="w-32" value={time} onChange={(event) => setTime(event.target.value)} />
                    </div>
                  </div>
                ) : null}
                {past ? <Notice>{tSafe("marketing.campaigns.wizard.past", "That time has passed. Choose a later one.")}</Notice> : null}
                {quiet && startsAt ? (
                  <Notice icon={<Moon className="mt-0.5 size-4 shrink-0" aria-hidden />} testId="campaign-quiet-hours">
                    {tSafe("marketing.campaigns.wizard.quietHours", "{start}–{end} are quiet hours: no offer goes out then. It will start at {when}.", {
                      start: options.quietHours.start,
                      end: options.quietHours.end,
                      when: clock(startsAt),
                    })}
                  </Notice>
                ) : null}
              </div>
            ) : null}
          </CardContent>
        </Card>

        <aside className="grid content-start gap-3">
          <Card>
            <CardContent className="grid gap-3">
              {live}
              {template ? (
                <p className="text-muted-foreground text-sm">{tSafe("marketing.campaigns.results.template", "Offer: {name}", { name: template.name })}</p>
              ) : null}
              {coupon ? (
                <p className="text-muted-foreground text-sm" data-testid="campaign-coupon-summary">
                  {separateCodes
                    ? tSafe("marketing.couponMessages.wizard.summaryPersonal", "Coupon: {name}, a code for each person", { name: coupon.name })
                    : tSafe("marketing.couponMessages.wizard.summaryShared", "Coupon: {name} ({code})", { name: coupon.name, code: coupon.code ?? "" })}
                </p>
              ) : null}
              <p className="text-muted-foreground text-xs">
                {tSafe("marketing.campaigns.wizard.limits", "Limits: no offers {start}–{end}; at most {count} offers per customer in {days} days.", {
                  start: options.quietHours.start,
                  end: options.quietHours.end,
                  count: options.frequencyCap.count,
                  days: options.frequencyCap.days,
                })}
              </p>
            </CardContent>
          </Card>
        </aside>
      </div>

      <div className="flex flex-wrap justify-between gap-2">
        <Button type="button" variant="secondary" disabled={index === 0 || busy} onClick={() => go(STEPS[index - 1]!)}>
          {tSafe("marketing.campaigns.wizard.back", "Back")}
        </Button>
        {step !== "when" ? (
          <div className="flex flex-col items-end gap-1">
            <Button type="button" disabled={!canLeave[step]} onClick={() => go(STEPS[index + 1]!)} data-testid="campaign-next">
              {tSafe("marketing.campaigns.wizard.next", "Next")}
            </Button>
            {/* Why Next waits, on the first step: the others say so beside their own fields. */}
            {step === "who" && !canLeave.who ? (
              <p className="text-muted-foreground text-xs" data-testid="campaign-next-why">
                {tSafe("marketing.campaigns.wizard.pickWho", "Pick Every customer, or at least one of the other choices.")}
              </p>
            ) : null}
          </div>
        ) : (
          <Button type="button" disabled={busy || !STEPS.every((entry) => canLeave[entry])} onClick={confirmOrSubmit} data-testid="campaign-submit">
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
            {when === "now"
              ? tSafe("marketing.campaigns.wizard.sendTo", "Send to {count} customers", { count: n(reached) })
              : tSafe("marketing.campaigns.wizard.scheduleFor", "Schedule for {count} customers", { count: n(reached) })}
          </Button>
        )}
      </div>

      <Dialog open={confirming} onOpenChange={(next) => (next || busy ? null : setConfirming(false))}>
        <DialogContent className="grid-cols-1" data-testid="campaign-confirm">
          <DialogHeader>
            <DialogTitle>{tSafe("marketing.campaigns.wizard.confirmTitle", "Send this offer to {count} customers?", { count: n(reached) })}</DialogTitle>
            <DialogDescription>
              {[
                channels.includes("sms") ? tSafe("marketing.campaigns.wizard.confirmSms", "About {parts} SMS to {count} people.", { parts: n(smsParts), count: n(smsSend) }) : null,
                channels.includes("email") ? tSafe("marketing.campaigns.wizard.confirmEmail", "{count} emails.", { count: n(count?.channels.email?.send ?? 0) }) : null,
                tSafe("marketing.campaigns.wizard.confirmNoUndo", "What has gone cannot be taken back."),
              ]
                .filter(Boolean)
                .join(" ")}
            </DialogDescription>
          </DialogHeader>
          {reached > TYPE_COUNT_OVER ? (
            <div className="grid gap-1.5">
              <Label htmlFor="campaign-type-count">{tSafe("marketing.campaigns.wizard.typeCount", "Type {count} to confirm", { count: String(reached) })}</Label>
              <Input id="campaign-type-count" inputMode="numeric" autoComplete="off" value={typed} onChange={(event) => setTyped(event.target.value)} />
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>
              {tSafe("common.cancel", "Cancel")}
            </Button>
            <Button type="button" disabled={busy || !typedOk} onClick={() => void submit()} data-testid="campaign-confirm-send">
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              {when === "now" ? tSafe("marketing.campaigns.wizard.confirmSend", "Yes, send it") : tSafe("marketing.campaigns.wizard.confirmSchedule", "Yes, schedule it")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

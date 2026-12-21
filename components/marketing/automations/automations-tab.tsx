"use client";

import { useMemo, useState } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { BarChart3 } from "@/components/icons/i/bar-chart-3";
import { Cake } from "@/components/icons/i/cake";
import { Gift } from "@/components/icons/i/gift";
import { HeartHandshake } from "@/components/icons/i/heart-handshake";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Mail } from "@/components/icons/i/mail";
import { Smartphone } from "@/components/icons/i/smartphone";
import { TrendingUp } from "@/components/icons/i/trending-up";
import type { LucideIcon } from "@/components/icons/types";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { AutomationView } from "@/lib/marketing/automations";
import type { CouponChoice } from "@/lib/marketing/campaign-coupons";
import { MESSAGE_CHANNELS, type MarketingAutomationKey, type MessageChannel } from "@/lib/marketing/marketing-values";
import { COUPON_BLANKS } from "@/lib/marketing/template-catalog";
import { cn } from "@/lib/utils";
import { DueRemindersCard } from "./due-reminders-card";

/** What the tab offers to choose from: the active offer templates and the segments. */
export interface AutomationChoices {
  templates: Array<{ id: string; name: string }>;
  segments: Array<{ id: string; name: string }>;
  /** The coupons a message may carry now (none while coupons are off). */
  coupons?: CouponChoice[];
}

const ICONS: Record<MarketingAutomationKey, LucideIcon> = {
  birthday: Cake,
  win_back: HeartHandshake,
  first_purchase: Gift,
  tier_up: TrendingUp,
};

/** The bounds lib/marketing/automations.ts keeps (AUTOMATION_BOUNDS); that module is the server's. */
const DAYS = { min: 7, max: 730 };

interface Draft {
  isEnabled: boolean;
  channels: MessageChannel[];
  templateId: string;
  segmentId: string;
  couponId: string;
  perPersonCode: boolean;
  hour: number;
  days: number;
}

function draftOf(row: AutomationView): Draft {
  return {
    isEnabled: row.isEnabled,
    channels: row.channels,
    templateId: row.templateId ?? "",
    segmentId: row.segmentId ?? "",
    couponId: row.couponId ?? "",
    perPersonCode: row.perPersonCode,
    hour: row.options.hour ?? 10,
    days: row.options.days ?? 60,
  };
}

function sameDraft(a: Draft, b: Draft): boolean {
  return (
    a.isEnabled === b.isEnabled &&
    a.channels.join() === b.channels.join() &&
    a.templateId === b.templateId &&
    a.segmentId === b.segmentId &&
    a.couponId === b.couponId &&
    a.perPersonCode === b.perPersonCode &&
    a.hour === b.hour &&
    a.days === b.days
  );
}

// i18n-prefix: marketing.automations.
/**
 * Marketing → Campaigns → "Automatic" (docs/CRM_PLAN.md §4.8): the four
 * messages posify sends by itself, each a card with its switch, channels,
 * offer template, hour (or days, for win-back), an optional segment, what it
 * has sent and a link to its results. Seeing them is marketing.view;
 * changing them marketing.manage.
 */
export function AutomationsTab({
  automations,
  choices,
  canManage,
  loyaltyOn,
}: {
  automations: AutomationView[];
  choices: AutomationChoices;
  canManage: boolean;
  loyaltyOn: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <div className="space-y-4" data-testid="campaigns-automatic">
      <p className="text-muted-foreground max-w-3xl text-sm">
        {tSafe(
          "marketing.automations.intro",
          "These go by themselves, written from one of your offer templates, only to customers who agreed to offers. They keep to the quiet hours (sent when they end), the limit of offers per customer and the day's SMS limit.",
        )}
      </p>
      {!canManage ? (
        <p className="text-muted-foreground text-sm">
          {tSafe("marketing.automations.readOnly", "You can see these; changing them needs the permission to manage marketing.")}
        </p>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-2">
        {automations.map((row) => (
          <AutomationCard key={row.key} automation={row} choices={choices} canManage={canManage} loyaltyOn={loyaltyOn} />
        ))}
        {/* CRM 2 P27: the due reminders, set in Settings → Notifications, and what they came to. */}
        <DueRemindersCard />
      </div>
    </div>
  );
}

function AutomationCard({
  automation,
  choices,
  canManage,
  loyaltyOn,
}: {
  automation: AutomationView;
  choices: AutomationChoices;
  canManage: boolean;
  loyaltyOn: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const router = useRouter();
  const locale = useLocale();
  const [saved, setSaved] = useState<Draft>(() => draftOf(automation));
  const [draft, setDraft] = useState<Draft>(() => draftOf(automation));
  const [saving, setSaving] = useState(false);
  const key = automation.key;
  const Icon = ICONS[key];
  const daily = key !== "tier_up";
  const dirty = !sameDraft(draft, saved);
  const prefix = `marketing.automations.items.${key}`;

  const title = {
    birthday: tSafe("marketing.automations.items.birthday.title", "Birthday wishes"),
    win_back: tSafe("marketing.automations.items.win_back.title", "We miss you"),
    first_purchase: tSafe("marketing.automations.items.first_purchase.title", "Thank you for the first purchase"),
    tier_up: tSafe("marketing.automations.items.tier_up.title", "Moved up a tier"),
  }[key];
  const description = {
    birthday: tSafe(
      "marketing.automations.items.birthday.description",
      "On the customer's birthday. Someone born on 29 February gets it on the 28th in other years.",
    ),
    win_back: tSafe(
      "marketing.automations.items.win_back.description",
      "When a customer last bought exactly the days below ago. Once each time: again only after they have bought again.",
    ),
    first_purchase: tSafe("marketing.automations.items.first_purchase.description", "The day after a customer's first purchase."),
    tier_up: tSafe(
      "marketing.automations.items.tier_up.description",
      "Right after a sale that moves the customer up to a higher loyalty tier, once for each tier.",
    ),
  }[key];

  // The template chosen stays a choice even when archived since, so the card shows what it holds.
  const templates = useMemo(() => {
    const list = [...choices.templates];
    if (automation.templateId && !list.some((row) => row.id === automation.templateId)) {
      list.push({ id: automation.templateId, name: automation.templateName ?? automation.templateId });
    }
    return list;
  }, [automation.templateId, automation.templateName, choices.templates]);

  // The coupon chosen stays a choice even when it can no longer be used, so the card shows what it holds.
  const coupons = useMemo(() => {
    // `code` undefined: not offered now, so whether it has a shared code is not known here.
    const list: Array<{ id: string; name: string; code?: string | null; value: string }> = [...(choices.coupons ?? [])];
    if (automation.couponId && !list.some((row) => row.id === automation.couponId)) {
      list.push({ id: automation.couponId, name: automation.couponName ?? automation.couponId, value: "" });
    }
    return list;
  }, [automation.couponId, automation.couponName, choices.coupons]);
  const coupon = coupons.find((row) => row.id === draft.couponId) ?? null;

  const hours = useMemo(() => {
    const clock = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
    return Array.from({ length: 24 }, (_, hour) => ({ value: hour, label: clock.format(new Date(Date.UTC(2000, 0, 1, hour))) }));
  }, [locale]);

  const save = async (next: Draft) => {
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        isEnabled: next.isEnabled,
        channels: next.channels,
        templateId: next.templateId || null,
        segmentId: next.segmentId || null,
        couponId: next.couponId || null,
      };
      if (next.couponId) body.perPersonCode = next.perPersonCode;
      if (daily) body.hour = next.hour;
      if (key === "win_back") body.days = next.days;
      const result = await apiClient.patch<{ automation: AutomationView }>(`/api/marketing/automations/${key}`, body);
      const fresh = draftOf(result.automation);
      setSaved(fresh);
      setDraft(fresh);
      toast.success(
        next.isEnabled !== saved.isEnabled
          ? next.isEnabled
            ? tSafe("marketing.automations.switchedOn", "{name} is on", { name: title })
            : tSafe("marketing.automations.switchedOff", "{name} is off", { name: title })
          : tSafe("marketing.automations.saved", "Saved"),
      );
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("marketing.automations.saveFailed", "Could not save")));
    } finally {
      setSaving(false);
    }
  };

  const toggleChannel = (channel: MessageChannel, on: boolean) =>
    setDraft((current) => ({
      ...current,
      channels: MESSAGE_CHANNELS.filter((value) => (value === channel ? on : current.channels.includes(value))),
    }));

  const disabled = !canManage || saving;
  const counts = automation.counts;

  return (
    <Card className="flex flex-col" data-testid={`automation-${key}`}>
      <CardHeader className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 space-y-0">
        <div className="flex min-w-0 gap-3">
          <span className="bg-muted text-muted-foreground flex size-9 shrink-0 items-center justify-center rounded-full">
            <Icon className="size-4" aria-hidden />
          </span>
          <div className="min-w-0 space-y-1">
            <CardTitle className="text-base">{title}</CardTitle>
            <CardDescription>{description}</CardDescription>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className={cn("text-sm font-medium", saved.isEnabled ? "text-status-success-ink" : "text-muted-foreground")}>
            {saved.isEnabled ? tSafe("marketing.automations.on", "On") : tSafe("marketing.automations.off", "Off")}
          </span>
          <Switch
            checked={draft.isEnabled}
            disabled={disabled}
            aria-label={title}
            onCheckedChange={(checked) => {
              const next = { ...draft, isEnabled: checked };
              setDraft(next);
              void save(next);
            }}
          />
        </div>
      </CardHeader>

      <CardContent className="flex-1 space-y-4">
        {key === "tier_up" && !loyaltyOn ? (
          <p className="rounded-md border border-status-warning-line bg-status-warning-soft px-3 py-2 text-sm text-status-warning-ink">
            {tSafe("marketing.automations.loyaltyOff", "Loyalty is switched off: nobody moves up a tier until it is on.")}
          </p>
        ) : null}

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{tSafe("marketing.automations.channels", "Send by")}</legend>
          <div className="flex flex-wrap gap-4">
            {MESSAGE_CHANNELS.map((channel) => (
              <label key={channel} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={draft.channels.includes(channel)}
                  disabled={disabled}
                  onCheckedChange={(checked) => toggleChannel(channel, checked === true)}
                />
                {channel === "sms" ? <Smartphone className="size-4" aria-hidden /> : <Mail className="size-4" aria-hidden />}
                {channel === "sms" ? tSafe("marketing.campaigns.channel.sms", "SMS") : tSafe("marketing.campaigns.channel.email", "Email")}
              </label>
            ))}
          </div>
        </fieldset>

        <div className="space-y-1.5">
          <Label htmlFor={`${prefix}-template`}>{tSafe("marketing.automations.template", "Template")}</Label>
          <NativeSelect
            id={`${prefix}-template`}
            value={draft.templateId}
            disabled={disabled}
            onChange={(event) => setDraft((current) => ({ ...current, templateId: event.target.value }))}
          >
            <option value="">{tSafe("marketing.automations.templatePlaceholder", "Choose an offer template")}</option>
            {templates.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </NativeSelect>
          {choices.templates.length === 0 ? (
            <p className="text-muted-foreground text-xs">
              {tSafe("marketing.automations.noTemplates", "You have no offer templates yet.")}{" "}
              <Link href="/marketing/templates" className="text-action-ink underline-offset-4 hover:underline">
                {tSafe("marketing.automations.writeTemplate", "Write one in Templates")}
              </Link>
            </p>
          ) : null}
        </div>

        {coupons.length > 0 ? (
          <div className="space-y-1.5" data-testid={`${prefix}-coupon`}>
            <Label htmlFor={`${prefix}-coupon`}>{tSafe("marketing.couponMessages.automation.coupon", "Coupon")}</Label>
            <NativeSelect
              id={`${prefix}-coupon`}
              value={draft.couponId}
              disabled={disabled}
              onChange={(event) => setDraft((current) => ({ ...current, couponId: event.target.value }))}
            >
              <option value="">{tSafe("marketing.couponMessages.automation.none", "No coupon")}</option>
              {coupons.map((row) => (
                <option key={row.id} value={row.id}>
                  {[row.name, row.code, row.value].filter(Boolean).join(" · ")}
                </option>
              ))}
            </NativeSelect>
            {coupon ? (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={draft.perPersonCode || coupon.code === null}
                  disabled={disabled || coupon.code === null}
                  onCheckedChange={(checked) => setDraft((current) => ({ ...current, perPersonCode: checked === true }))}
                />
                {tSafe("marketing.couponMessages.wizard.perPerson", "A separate code for each person")}
              </label>
            ) : null}
            <p className="text-muted-foreground text-xs">
              {tSafe("marketing.couponMessages.automation.hint", "The template's {coupon_code} becomes the code. With a separate code for each person, every message makes its customer a new code only they can use.", COUPON_BLANKS)}
            </p>
          </div>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          {daily ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${prefix}-hour`}>{tSafe("marketing.automations.hour", "Send from")}</Label>
              <NativeSelect
                id={`${prefix}-hour`}
                value={draft.hour}
                disabled={disabled}
                onChange={(event) => setDraft((current) => ({ ...current, hour: Number(event.target.value) }))}
              >
                {hours.map((row) => (
                  <option key={row.value} value={row.value}>
                    {row.label}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ) : null}
          {key === "win_back" ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${prefix}-days`}>{tSafe("marketing.automations.days", "Days since the last purchase")}</Label>
              <NumberInput
                id={`${prefix}-days`}
                value={draft.days}
                min={DAYS.min}
                max={DAYS.max}
                whenEmpty="keep"
                normalize={Math.round}
                disabled={disabled}
                onValueChange={(value) => setDraft((current) => ({ ...current, days: value ?? current.days }))}
              />
            </div>
          ) : null}
          <div className={cn("space-y-1.5", daily && key !== "win_back" ? "" : "sm:col-span-2")}>
            <Label htmlFor={`${prefix}-segment`}>{tSafe("marketing.automations.segment", "Only for")}</Label>
            <NativeSelect
              id={`${prefix}-segment`}
              value={draft.segmentId}
              disabled={disabled}
              onChange={(event) => setDraft((current) => ({ ...current, segmentId: event.target.value }))}
            >
              <option value="">{tSafe("marketing.automations.segmentEveryone", "Everyone who agreed to offers")}</option>
              {choices.segments.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </NativeSelect>
          </div>
        </div>
        {daily ? (
          <p className="text-muted-foreground text-xs">
            {tSafe("marketing.automations.hourHint", "On the business's clock. Inside the quiet hours it waits until they end.")}
          </p>
        ) : null}
      </CardContent>

      <CardFooter className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <div className="text-muted-foreground space-y-0.5 text-xs">
          <p className="tabular-nums">
            {tSafe("marketing.automations.stats.sent", "Sent")} {format.number(counts.sent)} · {tSafe("marketing.automations.stats.skipped", "Left out")}{" "}
            {format.number(counts.skipped)} · {tSafe("marketing.automations.stats.failed", "Failed")} {format.number(counts.failed)}
            {counts.waiting > 0 ? ` · ${tSafe("marketing.automations.stats.waiting", "Waiting for the quiet hours to end")} ${format.number(counts.waiting)}` : ""}
          </p>
          <p>
            {automation.lastSentAt
              ? tSafe("marketing.automations.lastSent", "Last sent {date}", {
                  date: format.dateTime(new Date(automation.lastSentAt), { dateStyle: "medium", timeStyle: "short" }),
                })
              : tSafe("marketing.automations.neverSent", "Nothing sent yet")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {automation.campaignId ? (
            <Button asChild variant="secondary" size="sm">
              <Link href={`/marketing/campaigns/${automation.campaignId}`}>
                <BarChart3 className="size-4" aria-hidden />
                {tSafe("marketing.automations.results", "See results")}
              </Link>
            </Button>
          ) : null}
          {canManage ? (
            <Button size="sm" disabled={!dirty || saving} onClick={() => void save(draft)}>
              {saving ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
              {tSafe("marketing.automations.save", "Save")}
            </Button>
          ) : null}
        </div>
      </CardFooter>
    </Card>
  );
}

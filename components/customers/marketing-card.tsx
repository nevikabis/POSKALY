"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Mail } from "@/components/icons/i/mail";
import { MessageSquare } from "@/components/icons/i/message-square";
import { Button } from "@/components/ui/button";
import { FormSection } from "@/components/common/form-layout";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { localeConfig, type Locale } from "@/config/i18n.config";
import { apiClient, describeApiError } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import { CONSENT_NOTE_MAX } from "@/lib/customers/marketing-consent-rules";
import {
  birthdayProblem,
  type CustomerBirthday,
  type CustomerMarketingView,
  type StaffConsentState,
} from "@/lib/customers/customer-marketing-fields";
import type { ConsentChannel, ConsentSource, ConsentState } from "@/lib/marketing/marketing-values";
import type { CustomerDetail } from "@/lib/customers/customer-types";

/**
 * The customer's marketing side on their Profile tab (docs/CRM_PLAN.md §4.2,
 * P2–P5): whether offers may go to them by SMS and by email, who changed that
 * and when (the last ten changes), their birthday and the language their
 * messages go out in. The add form takes the same birthday and language
 * fields (`BirthdayLanguageFields`) and the consent as two ticks.
 */

const NONE = "none";

type Tr = (key: string, fallback: string, values?: Record<string, string | number>) => string;

const STATE_WORDS: Record<ConsentState, string> = {
  not_asked: "Not asked",
  subscribed: "Agrees to offers",
  unsubscribed: "Does not want offers",
  invalid: "Not working",
};

const STATE_TONE: Record<ConsentState, string> = {
  not_asked: "border-status-neutral-line bg-status-neutral-soft text-status-neutral-ink",
  subscribed: "border-status-success-line bg-status-success-soft text-status-success-ink",
  unsubscribed: "border-status-warning-line bg-status-warning-soft text-status-warning-ink",
  invalid: "border-status-danger-line bg-status-danger-soft text-status-danger-ink",
};

const SOURCE_WORDS: Record<ConsentSource, string> = {
  in_store: "In the shop",
  pos: "At the till (POS)",
  import: "Import",
  unsubscribe_link: "Unsubscribe link",
  carrier_stop: "Replied STOP",
  system: "posify",
};

export function consentStateLabel(tSafe: Tr, state: ConsentState): string {
  return tSafe(`customers.marketing.states.${state}`, STATE_WORDS[state]);
}

function channelLabel(tSafe: Tr, channel: ConsentChannel): string {
  return channel === "sms" ? tSafe("customers.marketing.sms", "SMS offers") : tSafe("customers.marketing.email", "Email offers");
}

export function ConsentStateBadge({ state, label }: { state: ConsentState; label: string }) {
  return (
    <span className={cn("inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium", STATE_TONE[state])} data-state={state}>
      {label}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Birthday and language: the add form's and the card's fields
// ---------------------------------------------------------------------------

/** The fields as typed: strings, "" for none. */
export interface BirthdayLanguageValue {
  month: string;
  day: string;
  year: string;
  language: string;
}

export function birthdayLanguageValueOf(birthday: CustomerBirthday | null | undefined, language: string | null | undefined): BirthdayLanguageValue {
  return {
    month: birthday ? String(birthday.month) : "",
    day: birthday ? String(birthday.day) : "",
    year: birthday?.year ? String(birthday.year) : "",
    language: language ?? "",
  };
}

/**
 * The body's `birthday` (null: none), or the problem to show as a locale key
 * and its English words; the year is optional.
 */
export function birthdayBody(
  value: BirthdayLanguageValue,
): { birthday: CustomerBirthday | null } | { problem: { key: string; words: string } } {
  if (!value.month && !value.day && !value.year.trim()) return { birthday: null };
  if (!value.month || !value.day) {
    return { problem: { key: "customers.marketing.birthdayIncomplete", words: "Choose the month and the day, or neither" } };
  }
  const birthday: CustomerBirthday = {
    month: Number(value.month),
    day: Number(value.day),
    year: value.year.trim() ? Number(value.year.trim()) : null,
  };
  const problem = birthdayProblem(birthday);
  return problem ? { problem: { key: "customers.marketing.birthdayInvalid", words: problem } } : { birthday };
}

const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function languageName(code: string): string {
  return localeConfig[code as Locale]?.nativeName ?? code;
}

export function BirthdayLanguageFields({
  value,
  onChange,
  languages,
  defaultLanguage,
  disabled,
  idPrefix,
}: {
  value: BirthdayLanguageValue;
  onChange: (value: BirthdayLanguageValue) => void;
  languages: readonly string[];
  defaultLanguage: string | null;
  disabled?: boolean;
  idPrefix: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const monthNames = useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" });
    return Array.from({ length: 12 }, (_, index) => format.format(new Date(Date.UTC(2000, index, 1))));
  }, [locale]);
  const days = value.month ? MONTH_DAYS[Number(value.month) - 1]! : 31;
  const set = (patch: Partial<BirthdayLanguageValue>) => {
    const next = { ...value, ...patch };
    // A day the new month does not have is cleared, not kept.
    if (next.month && next.day && Number(next.day) > MONTH_DAYS[Number(next.month) - 1]!) next.day = "";
    onChange(next);
  };
  return (
    <div className="grid gap-4">
      <div className="grid gap-1.5">
        <Label>{tSafe("customers.marketing.birthday", "Birthday")}</Label>
        <div className="grid grid-cols-3 gap-2">
          <Select value={value.month || NONE} disabled={disabled} onValueChange={(month) => set({ month: month === NONE ? "" : month })}>
            <SelectTrigger id={`${idPrefix}-month`} aria-label={tSafe("customers.marketing.month", "Month")} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>{tSafe("customers.marketing.month", "Month")}</SelectItem>
              {monthNames.map((name, index) => (
                <SelectItem key={name} value={String(index + 1)}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={value.day || NONE} disabled={disabled} onValueChange={(day) => set({ day: day === NONE ? "" : day })}>
            <SelectTrigger id={`${idPrefix}-day`} aria-label={tSafe("customers.marketing.day", "Day")} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>{tSafe("customers.marketing.day", "Day")}</SelectItem>
              {Array.from({ length: days }, (_, index) => (
                <SelectItem key={index + 1} value={String(index + 1)}>
                  {index + 1}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            id={`${idPrefix}-year`}
            inputMode="numeric"
            aria-label={tSafe("customers.marketing.year", "Year (optional)")}
            placeholder={tSafe("customers.marketing.year", "Year (optional)")}
            value={value.year}
            maxLength={4}
            disabled={disabled}
            onChange={(event) => set({ year: event.target.value.replace(/\D/g, "") })}
          />
        </div>
        <p className="text-muted-foreground text-xs">
          {tSafe(
            "customers.marketing.birthdayHint",
            "The month and the day are enough; many would rather not say the year. Someone born on 29 February has their birthday on the 28th in other years.",
          )}
        </p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${idPrefix}-language`}>{tSafe("customers.marketing.language", "Language for messages")}</Label>
        <Select value={value.language || NONE} disabled={disabled} onValueChange={(language) => set({ language: language === NONE ? "" : language })}>
          <SelectTrigger id={`${idPrefix}-language`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>
              {tSafe("customers.marketing.languageDefault", "The business's language ({language})", {
                language: defaultLanguage ? languageName(defaultLanguage) : "—",
              })}
            </SelectItem>
            {languages.map((code) => (
              <SelectItem key={code} value={code}>
                {languageName(code)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The card
// ---------------------------------------------------------------------------

export function MarketingCard({
  customerId,
  canEdit,
  refreshKey,
  onCustomerChange,
}: {
  customerId: string;
  /** `customers.edit`: may change consent, the birthday and the language. */
  canEdit: boolean;
  /** Changes when the customer was saved elsewhere (a new number resets its consent): read again. */
  refreshKey?: string;
  onCustomerChange?: (customer: CustomerDetail) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [view, setView] = useState<CustomerMarketingView | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<ConsentChannel | null>(null);
  const [details, setDetails] = useState<BirthdayLanguageValue>(() => birthdayLanguageValueOf(null, null));
  const [savingDetails, setSavingDetails] = useState(false);

  const show = useCallback((next: CustomerMarketingView) => {
    setView(next);
    setDetails(birthdayLanguageValueOf(next.birthday, next.language));
  }, []);

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ marketing: CustomerMarketingView }>(`/api/customers/${customerId}/marketing`)
      .then((answer) => {
        if (live) show(answer.marketing);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [customerId, refreshKey, show]);

  const when = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }), [locale]);
  const day = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }), [locale]);

  const saved = birthdayLanguageValueOf(view?.birthday, view?.language);
  const detailsChanged = (Object.keys(saved) as Array<keyof BirthdayLanguageValue>).some((key) => saved[key] !== details[key]);

  const saveDetails = async () => {
    const birthday = birthdayBody(details);
    if ("problem" in birthday) {
      toast.error(tSafe(birthday.problem.key, birthday.problem.words));
      return;
    }
    setSavingDetails(true);
    try {
      const { customer } = await apiClient.patch<{ customer: CustomerDetail }>(`/api/customers/${customerId}`, {
        birthday: birthday.birthday,
        language: details.language || null,
      });
      toast.success(tSafe("customers.form.saved", "Changes saved"));
      const answer = await apiClient.get<{ marketing: CustomerMarketingView }>(`/api/customers/${customerId}/marketing`);
      show(answer.marketing);
      onCustomerChange?.(customer);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("customers.form.saveFailed", "The customer was not saved")));
    } finally {
      setSavingDetails(false);
    }
  };

  return (
    <div data-testid="customer-marketing-card">
      <FormSection
        title={tSafe("customers.marketing.title", "Marketing")}
        description={tSafe(
          "customers.marketing.description",
          "Offers by SMS and email go only to a customer who agrees. Receipts and reminders about their own account go either way.",
        )}
        fullWidth
      >
        <div className="space-y-6">
        {!view ? (
          failed ? (
            <p className="text-muted-foreground text-sm">{tSafe("customers.marketing.loadFailed", "Marketing details could not be loaded")}</p>
          ) : (
            <Loader2 className="text-muted-foreground h-5 w-5 animate-spin" aria-label={tSafe("common.loading", "Loading")} />
          )
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              {(["sms", "email"] as const).map((channel) => {
                const current = view[channel];
                const hasAddress = channel === "sms" ? view.hasPhone : view.hasEmail;
                const Icon = channel === "sms" ? MessageSquare : Mail;
                return (
                  <div key={channel} className="flex items-start justify-between gap-3 rounded-lg border p-3" data-testid={`consent-${channel}`}>
                    <div className="min-w-0 space-y-1">
                      <p className="flex items-center gap-1.5 text-sm font-medium">
                        <Icon className="text-muted-foreground h-4 w-4" />
                        {channelLabel(tSafe, channel)}
                      </p>
                      <ConsentStateBadge state={current.state} label={consentStateLabel(tSafe, current.state)} />
                      {current.at ? (
                        <p className="text-muted-foreground text-xs">
                          {tSafe("customers.marketing.since", "Since {date}", { date: day.format(new Date(current.at)) })}
                        </p>
                      ) : null}
                      {!hasAddress ? (
                        <p className="text-muted-foreground text-xs">
                          {channel === "sms"
                            ? tSafe("customers.marketing.noPhone", "No phone number yet: add one to ask them.")
                            : tSafe("customers.marketing.noEmail", "No email address yet: add one to ask them.")}
                        </p>
                      ) : current.state === "invalid" ? (
                        <p className="text-muted-foreground text-xs">
                          {tSafe("customers.marketing.invalidHint", "Messages to this one do not arrive. Change it in the contact details to ask again.")}
                        </p>
                      ) : null}
                    </div>
                    {canEdit ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={current.state === "invalid" || (!hasAddress && current.state !== "subscribed")}
                        onClick={() => setEditing(channel)}
                        data-testid={`consent-${channel}-change`}
                      >
                        {tSafe("customers.marketing.change", "Change")}
                      </Button>
                    ) : null}
                  </div>
                );
              })}
            </div>

            <BirthdayLanguageFields
              idPrefix="customer-marketing"
              value={details}
              onChange={setDetails}
              languages={view.languages}
              defaultLanguage={view.defaultLanguage}
              disabled={!canEdit || savingDetails}
            />
            {canEdit ? (
              <div className="flex justify-end">
                <Button type="button" size="sm" disabled={!detailsChanged || savingDetails} onClick={() => void saveDetails()} data-testid="marketing-details-save">
                  {savingDetails ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  {tSafe("common.save", "Save")}
                </Button>
              </div>
            ) : null}

            <div className="space-y-2">
              <p className="text-sm font-medium">{tSafe("customers.marketing.history", "Recent changes")}</p>
              {view.events.length === 0 ? (
                <p className="text-muted-foreground text-sm">{tSafe("customers.marketing.historyEmpty", "No changes yet: they have not been asked.")}</p>
              ) : (
                <ul className="divide-y divide-border border-y border-border text-sm" data-testid="consent-history">
                  {view.events.map((event) => (
                    <li key={event.id} className="space-y-0.5 px-3 py-2">
                      <p className="flex flex-wrap items-center gap-x-1.5">
                        <span className="font-medium">{channelLabel(tSafe, event.channel)}</span>
                        <span className="text-muted-foreground">
                          {consentStateLabel(tSafe, event.from)} → {consentStateLabel(tSafe, event.to)}
                        </span>
                      </p>
                      <p className="text-muted-foreground text-xs">
                        {[
                          when.format(new Date(event.at)),
                          tSafe(`customers.marketing.sources.${event.source}`, SOURCE_WORDS[event.source]),
                          event.byName ?? tSafe("customers.marketing.bySystem", "posify"),
                        ].join(" · ")}
                      </p>
                      {event.note ? <p className="text-xs">“{event.note}”</p> : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
        </div>
      </FormSection>
      {view && editing ? (
        <ConsentDialog
          customerId={customerId}
          channel={editing}
          current={view[editing].state}
          hasAddress={editing === "sms" ? view.hasPhone : view.hasEmail}
          onClose={() => setEditing(null)}
          onSaved={(next) => {
            show(next);
            setEditing(null);
          }}
        />
      ) : null}
    </div>
  );
}

function ConsentDialog({
  customerId,
  channel,
  current,
  hasAddress,
  onClose,
  onSaved,
}: {
  customerId: string;
  channel: ConsentChannel;
  current: ConsentState;
  hasAddress: boolean;
  onClose: () => void;
  onSaved: (view: CustomerMarketingView) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [to, setTo] = useState<StaffConsentState>(current === "subscribed" ? "unsubscribed" : "subscribed");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  // One key per dialog: a retry after a lost answer writes the change once.
  const [requestKey] = useState(() => `consent-${crypto.randomUUID()}`);
  // P3: they asked for no more offers; agreeing again needs to say how.
  const needsNote = current === "unsubscribed" && to === "subscribed";

  const save = async () => {
    if (needsNote && !note.trim()) return;
    setSaving(true);
    try {
      const answer = await apiClient.post<{ changed: boolean; marketing: CustomerMarketingView }>(
        `/api/customers/${customerId}/consent`,
        { channel, to, ...(note.trim() ? { note: note.trim() } : {}) },
        { headers: { "Idempotency-Key": requestKey } },
      );
      if (answer.changed) toast.success(tSafe("customers.form.saved", "Changes saved"));
      else if (current === "not_asked" && to === "unsubscribed") {
        toast.info(tSafe("customers.marketing.neverAsked", "They were never asked, so nothing changes: offers do not go to them anyway."));
      } else toast.info(tSafe("customers.marketing.unchanged", "Nothing changed"));
      onSaved(answer.marketing);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("customers.marketing.saveFailed", "The consent was not saved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="grid-cols-1" data-testid="consent-dialog">
        <DialogHeader>
          <DialogTitle>{channelLabel(tSafe, channel)}</DialogTitle>
          <DialogDescription>
            {tSafe("customers.marketing.now", "Now: {state}", { state: consentStateLabel(tSafe, current) })}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 py-2">
          <RadioGroup value={to} onValueChange={(value) => setTo(value as StaffConsentState)} className="grid gap-2">
            <Label htmlFor="consent-to-subscribed" className={cn("flex cursor-pointer items-center gap-2 rounded-md border p-3 font-normal", !hasAddress && "opacity-50")}>
              <RadioGroupItem id="consent-to-subscribed" value="subscribed" disabled={!hasAddress} />
              {channel === "sms"
                ? tSafe("customers.marketing.agreeSms", "They agree to get offers by SMS")
                : tSafe("customers.marketing.agreeEmail", "They agree to get offers by email")}
            </Label>
            <Label htmlFor="consent-to-unsubscribed" className="flex cursor-pointer items-center gap-2 rounded-md border p-3 font-normal">
              <RadioGroupItem id="consent-to-unsubscribed" value="unsubscribed" />
              {tSafe("customers.marketing.refuse", "They do not want offers")}
            </Label>
          </RadioGroup>
          <div className="grid gap-1.5">
            <Label htmlFor="consent-note">
              {needsNote ? tSafe("customers.marketing.noteRequired", "Note (needed)") : tSafe("customers.marketing.noteOptional", "Note (optional)")}
            </Label>
            <Textarea id="consent-note" rows={2} maxLength={CONSENT_NOTE_MAX} value={note} onChange={(event) => setNote(event.target.value)} />
            {needsNote ? (
              <p className="text-muted-foreground text-xs" data-testid="consent-note-hint">
                {tSafe(
                  "customers.marketing.noteHint",
                  "They asked for no more offers before. Write how they agreed again, for example: came in and agreed again.",
                )}
              </p>
            ) : null}
          </div>
          <p className="text-muted-foreground text-xs">
            {tSafe("customers.marketing.logHint", "The change is kept with your name and the time, and in the activity log.")}
          </p>
        </div>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={saving || (needsNote && !note.trim())} onClick={() => void save()} data-testid="consent-save">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {tSafe("common.save", "Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}


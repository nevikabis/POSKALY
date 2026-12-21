"use client";

import { useMemo, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { localeConfig, type Locale } from "@/config/i18n.config";
import { apiClient, describeApiError, isKeptRefusal, refusalMessage } from "@/lib/api/client";
import {
  AUTOMATIC_TEMPLATES,
  allowedTemplateFields,
  COUPON_BLANKS,
  cleanTemplateContent,
  emailParagraphs,
  fillTemplate,
  firstNameOf,
  TEMPLATE_LIMITS,
  templateProblems,
  type AutomaticTemplateEvent,
  type MessageTemplateContent,
  type MessageTemplateText,
  type TemplateChannel,
  type TemplateProblem,
} from "@/lib/marketing/template-catalog";
import { buildNotificationSmsBody, measureSmsText } from "@/lib/sms/sms-text";
import { cn } from "@/lib/utils";
import { useCurrencyFormatter } from "@/providers/currency-provider";

/**
 * One template's editor (docs/CRM_PLAN.md §4.4): the words on the left, by
 * language, and on the right what a customer would get, filled in for a
 * sample customer, with the text's length and how many SMS it is billed as.
 *
 * An automatic message shows what goes today where the owner wrote nothing:
 * their words in that language, else in the business's default language, else
 * posify's own. Typing changes only the language on screen; "Default text"
 * drops that language's own words. Nothing the owner leaves equal to what
 * would go anyway is saved.
 */

type Field = keyof MessageTemplateText;

export type EditorTarget =
  | { kind: "automatic"; event: AutomaticTemplateEvent; content: MessageTemplateContent; defaults: Record<string, MessageTemplateText> }
  | { kind: "promotional"; id: string | null; name: string; content: MessageTemplateContent };

export interface EditorBusiness {
  name: string;
  phone: string;
  currency: string;
}


function problemText(tSafe: ReturnType<typeof useFallbackTranslator>, problem: TemplateProblem, languageName: (code: string) => string): string {
  switch (problem.code) {
    case "unknown_field":
      return tSafe("marketing.templates.problems.unknownField", "{fields} cannot be filled in. You can use: {allowed}", {
        fields: problem.fields.map((name) => `{${name}}`).join(", "),
        allowed: problem.allowed.map((name) => `{${name}}`).join(" "),
      });
    case "too_long":
      return tSafe("marketing.templates.problems.tooLong", "At most {max} characters", { max: problem.max });
    case "button_url":
      return tSafe("marketing.templates.problems.buttonUrl", "A button needs a link starting with https://");
    case "button_label":
      return tSafe("marketing.templates.problems.buttonLabel", "A button needs its words");
    case "needs_default_language":
      return tSafe("marketing.templates.problems.needsDefaultLanguage", "Write it in {language} first, the business's default language", {
        language: languageName(problem.locale),
      });
    case "email_incomplete":
      return tSafe("marketing.templates.problems.emailIncomplete", "An email needs both a subject and its words");
    case "name_required":
      return tSafe("marketing.templates.problems.nameRequired", "Give it a name");
    case "empty":
      return tSafe("marketing.templates.problems.empty", "Write the message");
    default:
      return tSafe("marketing.templates.problems.other", "This cannot be saved");
  }
}

export function TemplateEditor({
  target,
  locales,
  defaultLocale,
  business,
  canManage,
  onClose,
  onSaved,
}: {
  target: EditorTarget;
  locales: readonly string[];
  defaultLocale: string;
  business: EditorBusiness;
  canManage: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const money = useCurrencyFormatter(business.currency);
  const [locale, setLocale] = useState(defaultLocale);
  const [draft, setDraft] = useState<MessageTemplateContent>(() => cleanTemplateContent(target.content));
  const [name, setName] = useState(target.kind === "promotional" ? target.name : "");
  const [saving, setSaving] = useState(false);
  const [requestKey, setRequestKey] = useState(() => `template-${crypto.randomUUID()}`);
  // The field the owner was last in: a blank chip goes in at its cursor.
  const [lastField, setLastField] = useState<{ field: Field; element: HTMLInputElement | HTMLTextAreaElement } | null>(null);

  const languageName = (code: string) => localeConfig[code as Locale]?.nativeName ?? code;
  const channels: readonly TemplateChannel[] = target.kind === "automatic" ? AUTOMATIC_TEMPLATES[target.event].channels : ["sms", "email"];
  const allowed = allowedTemplateFields(target.kind === "automatic" ? { kind: "automatic", event: target.event } : { kind: "promotional" });

  /** What would go for a field in this language: its own words, else the default language's, else posify's. */
  const inherited = (code: string, field: Field): string =>
    (code !== defaultLocale ? draft[defaultLocale]?.[field] : undefined) ??
    (target.kind === "automatic" ? (target.defaults[code]?.[field] ?? "") : "");
  const effective = (field: Field) => draft[locale]?.[field] ?? inherited(locale, field);
  const ownHere = Object.keys(draft[locale] ?? {}).length > 0;

  const setField = (field: Field, value: string) => {
    setDraft((current) => {
      const text: MessageTemplateText = { ...current[locale] };
      // Equal to what goes anyway: not the owner's own words.
      if (value === inherited(locale, field) || (!value && field.startsWith("button"))) delete text[field];
      else text[field] = value;
      const next = { ...current };
      if (Object.keys(text).length > 0) next[locale] = text;
      else delete next[locale];
      return next;
    });
  };

  const resetLanguage = () => {
    setDraft((current) => {
      const next = { ...current };
      delete next[locale];
      return next;
    });
  };

  // Before any field was clicked into, a blank goes at the end of the first
  // words field there is (the text message, else the email's), not nowhere
  // (docs/CRM_PLAN.md §14 U12).
  const firstWordsField = (): { field: Field; element: HTMLInputElement | HTMLTextAreaElement } | null => {
    for (const field of ["sms", "emailBody"] as const) {
      const element = document.getElementById(`template-${field}`);
      if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) return { field, element };
    }
    return null;
  };

  const insertBlank = (blank: string) => {
    const target = lastField ?? firstWordsField();
    const token = `{${blank}}`;
    if (!target) return;
    const { element, field } = target;
    // A field never clicked into reads its cursor as 0: the blank goes at its end instead.
    const start = lastField ? (element.selectionStart ?? element.value.length) : element.value.length;
    const end = lastField ? (element.selectionEnd ?? start) : start;
    const value = `${element.value.slice(0, start)}${token}${element.value.slice(end)}`;
    setField(field, value);
    requestAnimationFrame(() => {
      element.focus();
      element.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const cleaned = useMemo(() => cleanTemplateContent(draft), [draft]);
  const problems = useMemo(
    () =>
      templateProblems({
        template: target.kind === "automatic" ? { kind: "automatic", event: target.event } : { kind: "promotional", name },
        content: cleaned,
        locales,
        defaultLocale,
      }),
    [cleaned, defaultLocale, locales, name, target],
  );
  const problemAt = (field: string) => problems[`content.${locale}.${field}`];
  const otherProblems = Object.entries(problems).filter(([key]) => !key.startsWith(`content.${locale}.`) && key !== "name");

  // The sample customer the preview is written for.
  const today = new Date();
  const sample: Record<string, string> = {
    customer_name: "Sumon Ahmed",
    first_name: firstNameOf("Sumon Ahmed"),
    business: business.name,
    business_phone: business.phone,
    sale_number: "POS000123",
    amount: money(1250),
    due: money(250),
    date: format.dateTime(today, { dateStyle: "medium" }),
    from: format.dateTime(new Date(today.getFullYear(), today.getMonth(), 1), { dateStyle: "medium" }),
    to: format.dateTime(today, { dateStyle: "medium" }),
    tier: "Gold",
    points: format.number(1250),
    store_credit: money(300),
    // A coupon's blanks (CRM W4-A): a code as a campaign makes one, 10% off, a week from today.
    coupon_code: "K7MP2QX9RT",
    coupon_value: format.number(0.1, { style: "percent" }),
    coupon_ends: format.dateTime(new Date(today.getTime() + 7 * 86_400_000), { dateStyle: "medium" }),
    // CRM 2 P45, P46: the customer's own page and the feedback page, as long as a real link is (the text's length counts it).
    portal_link: "https://your-shop.com/c/c1Xk3vQ9mP2tR7wY4bN8cL5hJ0dF6gS1aZ-eU3iO9kT2xW7qV4nB8mC5yH0rL6pD",
    feedback_link: "https://your-shop.com/f/f1Q8rT2wE6yU9iO3pA7sD1fG5hJ0kL4zX8cV2bN6mQ9wE3rT7yU",
  };
  const smsBody = channels.includes("sms") ? buildNotificationSmsBody({ storeName: business.name, message: fillTemplate(effective("sms"), sample) }) : "";
  const measure = measureSmsText(smsBody);
  const subject = fillTemplate(effective("emailSubject"), sample);
  const paragraphs = emailParagraphs(fillTemplate(effective("emailBody"), sample));
  const buttonLabel = effective("buttonLabel");
  const buttonUrl = effective("buttonUrl");

  const save = async () => {
    setSaving(true);
    const headers = { "Idempotency-Key": requestKey };
    try {
      if (target.kind === "automatic") {
        await apiClient.put(`/api/marketing/templates/automatic/${target.event}`, { content: cleaned }, { headers });
      } else if (target.id) {
        await apiClient.patch(`/api/marketing/templates/${target.id}`, { name: name.trim(), content: cleaned }, { headers });
      } else {
        await apiClient.post("/api/marketing/templates", { name: name.trim(), content: cleaned }, { headers });
      }
      toast.success(tSafe("marketing.templates.saved", "Template saved"));
      onSaved();
    } catch (error) {
      if (isKeptRefusal(error)) setRequestKey(`template-${crypto.randomUUID()}`);
      toast.error(refusalMessage(error) ?? describeApiError(error, tSafe("marketing.templates.saveFailed", "The template was not saved")));
    } finally {
      setSaving(false);
    }
  };

  const title =
    target.kind === "automatic"
      ? tSafe(`marketing.templates.events.${target.event}.name`, target.event)
      : target.id
        ? tSafe("marketing.templates.offers.edit", "Edit offer")
        : tSafe("marketing.templates.offers.new", "New offer");

  const fieldInput = (field: Field, label: string, options: { multiline?: boolean; rows?: number; hint?: string; placeholder?: string } = {}) => {
    const id = `template-${field}`;
    const problem = problemAt(field);
    const common = {
      id,
      value: effective(field),
      disabled: !canManage,
      maxLength: TEMPLATE_LIMITS[field],
      placeholder: options.placeholder,
      "aria-invalid": problem ? true : undefined,
      onFocus: (event: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) => {
        setLastField({ field, element: event.currentTarget });
      },
    };
    return (
      <div className="grid gap-1.5">
        <Label htmlFor={id}>{label}</Label>
        {options.multiline ? (
          <Textarea {...common} rows={options.rows ?? 3} onChange={(event) => setField(field, event.target.value)} />
        ) : (
          <Input {...common} onChange={(event) => setField(field, event.target.value)} />
        )}
        {problem ? (
          <p className="text-status-danger-ink text-xs" role="alert">
            {problemText(tSafe, problem, languageName)}
          </p>
        ) : options.hint ? (
          <p className="text-muted-foreground text-xs">{options.hint}</p>
        ) : null}
      </div>
    );
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="max-h-[92vh] grid-cols-1 overflow-y-auto sm:max-w-5xl" data-testid="template-editor">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {target.kind === "automatic"
              ? tSafe(`marketing.templates.events.${target.event}.when`, "")
              : tSafe("marketing.templates.offers.hint", "An offer goes only to customers who agreed to offers on that channel.")}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
          <div className="grid min-w-0 content-start gap-4">
            {target.kind === "promotional" ? (
              <div className="grid gap-1.5">
                <Label htmlFor="template-name" required>{tSafe("marketing.templates.offers.name", "Name")}</Label>
                <Input
                  id="template-name"
                  value={name}
                  maxLength={TEMPLATE_LIMITS.name}
                  disabled={!canManage}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={tSafe("marketing.templates.offers.namePlaceholder", "Weekend offer")}
                />
                {problems.name ? <p className="text-status-danger-ink text-xs">{problemText(tSafe, problems.name, languageName)}</p> : null}
              </div>
            ) : null}

            <div className="flex flex-wrap items-end gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="template-language">{tSafe("marketing.templates.language", "Language")}</Label>
                <Select value={locale} onValueChange={setLocale}>
                  <SelectTrigger id="template-language" className="w-56">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {locales.map((code) => (
                      <SelectItem key={code} value={code}>
                        {languageName(code)}
                        {code === defaultLocale ? ` · ${tSafe("marketing.templates.defaultLanguage", "default")}` : ""}
                        {draft[code] ? " ●" : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {target.kind === "automatic" ? (
                <Badge variant={ownHere ? "default" : "secondary"} className="mb-2">
                  {ownHere ? tSafe("marketing.templates.status.ownWords", "Your words") : tSafe("marketing.templates.status.default", "Default text")}
                </Badge>
              ) : null}
              {canManage && ownHere ? (
                <Button type="button" variant="secondary" size="sm" className="mb-1" onClick={resetLanguage} data-testid="template-reset">
                  <RotateCcw className="size-4" aria-hidden />
                  {target.kind === "automatic"
                    ? tSafe("marketing.templates.resetDefault", "Back to the default text")
                    : tSafe("marketing.templates.clearLanguage", "Clear this language")}
                </Button>
              ) : null}
            </div>

            {channels.includes("sms")
              ? fieldInput("sms", tSafe("marketing.templates.fields.sms", "Text message"), { multiline: true, rows: 3 })
              : null}
            {channels.includes("email") ? (
              <>
                {fieldInput("emailSubject", tSafe("marketing.templates.fields.emailSubject", "Email subject"))}
                {fieldInput("emailBody", tSafe("marketing.templates.fields.emailBody", "Email words"), {
                  multiline: true,
                  rows: 6,
                  hint: tSafe("marketing.templates.fields.emailBodyHint", "Leave an empty line between paragraphs."),
                })}
                <div className="grid gap-4 sm:grid-cols-2">
                  {fieldInput("buttonLabel", tSafe("marketing.templates.fields.buttonLabel", "Button (optional)"), {
                    placeholder: tSafe("marketing.templates.fields.buttonLabelPlaceholder", "Visit us"),
                  })}
                  {fieldInput("buttonUrl", tSafe("marketing.templates.fields.buttonUrl", "Button link"), { placeholder: "https://" })}
                </div>
              </>
            ) : null}

            <div className="grid gap-2 rounded-md border p-3">
              <p className="text-sm font-medium">{tSafe("marketing.templates.blanks.title", "Blanks you can use")}</p>
              <div className="flex flex-wrap gap-1.5">
                {allowed.map((blank) => (
                  <Button
                    key={blank}
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={!canManage}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => insertBlank(blank)}
                    title={tSafe(`marketing.templates.blanks.${blank}`, blank)}
                    className="h-7 px-2.5 font-mono text-caption"
                  >
                    {`{${blank}}`}
                  </Button>
                ))}
              </div>
              <p className="text-muted-foreground text-xs">
                {tSafe(
                  "marketing.templates.blanks.firstNameHint",
                  "{first_name} is the first word of the name. Where the family name comes first, use {customer_name}.",
                  { first_name: "{first_name}", customer_name: "{customer_name}" },
                )}
              </p>
              {target.kind === "promotional" ? (
                <p className="text-muted-foreground text-xs" data-testid="template-coupon-hint">
                  {tSafe(
                    "marketing.templates.blanks.couponHint",
                    "{coupon_code}, {coupon_value} and {coupon_ends} are filled from the coupon a campaign or an automatic message carries. An offer sent to one customer cannot use them.",
                    COUPON_BLANKS,
                  )}
                </p>
              ) : null}
            </div>

            {otherProblems.length > 0 ? (
              <div className="text-status-danger-ink grid gap-1 text-xs" role="alert">
                {otherProblems.map(([key, problem]) => {
                  const code = key.split(".")[1];
                  return <p key={key}>{code && key.startsWith("content.") ? `${languageName(code)}: ` : ""}{problemText(tSafe, problem, languageName)}</p>;
                })}
              </div>
            ) : null}
          </div>

          <aside className="bg-muted/40 grid min-w-0 content-start gap-4 rounded-lg border p-4" aria-label={tSafe("marketing.templates.preview.title", "Preview")}>
            <p className="text-muted-foreground text-xs">
              {tSafe("marketing.templates.preview.title", "Preview")} · {tSafe("marketing.templates.preview.sample", "for a sample customer, Sumon Ahmed")}
            </p>
            {channels.includes("sms") ? (
              <div className="grid gap-1.5">
                <p className="text-xs font-medium">{tSafe("marketing.templates.fields.sms", "Text message")}</p>
                <div className="bg-background max-w-[18rem] rounded-2xl rounded-es-sm border px-3 py-2 text-sm whitespace-pre-wrap" data-testid="sms-preview">
                  {smsBody}
                </div>
                <p className={cn("text-xs tabular-nums", measure.segments > 1 ? "text-status-warning-ink" : "text-muted-foreground")} data-testid="sms-measure">
                  {tSafe("marketing.templates.preview.measure", "{characters} characters · {encoding} · {segments, plural, one {# SMS} other {# SMS}}", {
                    characters: measure.characters,
                    encoding: measure.encoding === "GSM-7" ? "GSM-7" : "Unicode",
                    segments: measure.segments,
                  })}
                </p>
              </div>
            ) : null}
            {channels.includes("email") ? (
              <div className="grid gap-1.5">
                <p className="text-xs font-medium">{tSafe("marketing.templates.preview.email", "Email")}</p>
                <div className="bg-background grid gap-2 rounded-lg border p-3 text-sm">
                  <p className="font-semibold">{subject}</p>
                  {target.kind === "automatic" && target.event === "receipt" ? (
                    <p className="text-muted-foreground rounded border border-dashed p-2 text-xs">
                      {tSafe("marketing.templates.preview.receiptBody", "The receipt itself: items, totals and payments")}
                    </p>
                  ) : null}
                  {paragraphs.map((paragraph, index) => (
                    <p key={index} className="whitespace-pre-wrap">
                      {paragraph}
                    </p>
                  ))}
                  {buttonLabel && buttonUrl ? (
                    <span className="bg-primary text-primary-foreground w-fit rounded-md px-3 py-1.5 text-xs font-semibold">{fillTemplate(buttonLabel, sample)}</span>
                  ) : null}
                </div>
              </div>
            ) : null}
          </aside>
        </div>

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            {canManage ? tSafe("common.cancel", "Cancel") : tSafe("common.close", "Close")}
          </Button>
          {canManage ? (
            <Button type="button" disabled={saving || Object.keys(problems).length > 0} onClick={() => void save()} data-testid="template-save">
              {saving ? <Loader2 className="size-4 animate-spin" /> : null}
              {tSafe("common.save", "Save")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}


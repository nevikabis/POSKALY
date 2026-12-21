"use client";

import { useEffect, useMemo, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Mail } from "@/components/icons/i/mail";
import { Smartphone } from "@/components/icons/i/smartphone";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError, isKeptRefusal, refusalMessage } from "@/lib/api/client";
import type { CustomerMarketingView } from "@/lib/customers/customer-marketing-fields";
import { MESSAGE_CHANNELS, type ConsentState, type MessageChannel } from "@/lib/marketing/marketing-values";
import {
  COMMON_TEMPLATE_FIELDS,
  PROMOTIONAL_TEMPLATE_FIELDS,
  TEMPLATE_LIMITS,
  fillTemplate,
  firstNameOf,
  templateFieldsIn,
} from "@/lib/marketing/template-catalog";
import type { PromotionalTemplateRow } from "@/lib/marketing/templates";
import { buildNotificationSmsBody, measureSmsText } from "@/lib/sms/sms-text";
import { cn } from "@/lib/utils";
import { useAppSettings } from "@/providers/app-settings-provider";

/**
 * "Send message" to one customer (docs/CRM_PLAN.md P15, §4.5), from their
 * page's header and their Messages tab (marketing.send).
 *
 * The kind must be chosen first, never assumed: a **service message** is
 * about their own purchase or account ("the item you ordered has arrived"),
 * needs no consent and carries no offer blanks; an **offer** goes only on a
 * channel they agreed to, from one of the offer templates or in words written
 * here, and obeys the quiet hours and the limits (the server refuses
 * otherwise, and says why). Each channel answers on its own: sent, waiting,
 * or not sent and why.
 */

/** Fired on `window` after a message went, so the customer's Messages tab reads its history again. */
export const CUSTOMER_MESSAGES_CHANGED = "posify:customer-messages-changed";

type Kind = "service" | "promotional";
const OWN_WORDS = "own";

export interface SendMessageCustomer {
  id: string;
  name: string;
  phone: string;
  email: string;
  isActive: boolean;
}

interface Result {
  channel: MessageChannel;
  status: string;
  to: string | null;
  reason?: string;
}

/** Why a channel cannot carry this kind of message for this customer; null: it can. */
export function channelBlock(kind: Kind | null, channel: MessageChannel, view: Pick<CustomerMarketingView, "sms" | "email" | "hasPhone" | "hasEmail">): string | null {
  const has = channel === "sms" ? view.hasPhone : view.hasEmail;
  const state: ConsentState = (channel === "sms" ? view.sms : view.email).state;
  if (!has) return "no_address";
  if (kind !== "promotional") return null;
  if (state === "invalid") return "invalid";
  if (state === "unsubscribed") return "unsubscribed";
  if (state !== "subscribed") return "no_consent";
  return null;
}

export function SendMessageDialog({
  customer,
  open,
  onOpenChange,
  onSent,
}: {
  customer: SendMessageCustomer;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSent?: () => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const { storeName } = useAppSettings();
  const [view, setView] = useState<CustomerMarketingView | null>(null);
  const [templates, setTemplates] = useState<PromotionalTemplateRow[]>([]);
  const [kind, setKind] = useState<Kind | null>(null);
  const [channels, setChannels] = useState<MessageChannel[]>([]);
  const [templateId, setTemplateId] = useState(OWN_WORDS);
  const [sms, setSms] = useState("");
  const [subject, setSubject] = useState("");
  const [bodyText, setBodyText] = useState("");
  const [sending, setSending] = useState(false);
  const [results, setResults] = useState<Result[] | null>(null);
  const [requestKey, setRequestKey] = useState(() => `message-${crypto.randomUUID()}`);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setView(null);
    setKind(null);
    setChannels([]);
    setTemplateId(OWN_WORDS);
    setSms("");
    setSubject("");
    setBodyText("");
    setResults(null);
    setRequestKey(`message-${crypto.randomUUID()}`);
    Promise.all([
      apiClient.get<{ marketing: CustomerMarketingView }>(`/api/customers/${customer.id}/marketing`),
      apiClient.get<{ promotional: PromotionalTemplateRow[] }>("/api/marketing/templates").catch(() => ({ promotional: [] })),
    ])
      .then(([marketing, list]) => {
        if (!live) return;
        setView(marketing.marketing);
        setTemplates(list.promotional.filter((row) => row.isActive));
      })
      .catch((error) => {
        if (live) toast.error(describeApiError(error, tSafe("marketing.sendMessage.loadFailed", "The customer's details could not be loaded")));
      });
    return () => {
      live = false;
    };
  }, [customer.id, open, tSafe]);

  const reason = (code: string | undefined) =>
    ({
      no_address: tSafe("marketing.sendMessage.reason.no_address", "No number or address on file"),
      no_consent: tSafe("marketing.sendMessage.reason.no_consent", "Has not agreed to offers"),
      unsubscribed: tSafe("marketing.sendMessage.reason.unsubscribed", "Said no to offers"),
      invalid: tSafe("marketing.sendMessage.reason.invalid", "Number or address does not work"),
      frequency: tSafe("marketing.sendMessage.reason.frequency", "Had enough offers lately"),
      daily_cap: tSafe("marketing.sendMessage.reason.daily_cap", "Today's offer SMS limit is reached"),
      no_opt_out_line: tSafe("marketing.sendMessage.reason.no_opt_out_line", "No opt-out line: write it in Settings → Marketing"),
      no_text: tSafe("marketing.sendMessage.reason.no_text", "No words for this channel"),
    })[code ?? ""] ?? code ?? "";

  const offer = kind === "promotional";
  const ownWords = !offer || templateId === OWN_WORDS;
  const allowed: readonly string[] = offer ? PROMOTIONAL_TEMPLATE_FIELDS : COMMON_TEMPLATE_FIELDS;
  const blocked = (channel: MessageChannel) => (view ? channelBlock(kind, channel, view) : "no_address");
  const template = templates.find((row) => row.id === templateId) ?? null;
  const templateMissing = (channel: MessageChannel) => {
    if (!template) return false;
    return Object.values(template.content).every((words) => (channel === "sms" ? !words?.sms?.trim() : !(words?.emailSubject?.trim() && words?.emailBody?.trim())));
  };

  // A channel the kind no longer allows is no longer ticked.
  useEffect(() => {
    if (!view) return;
    setChannels((current) => current.filter((channel) => channelBlock(kind, channel, view) === null));
  }, [kind, view]);

  const unknownIn = (text: string) => templateFieldsIn(text).filter((name) => !allowed.includes(name));
  const sample = useMemo(
    () => ({ customer_name: customer.name, first_name: firstNameOf(customer.name), business: storeName, business_phone: "", tier: "", points: "", store_credit: "" }),
    [customer.name, storeName],
  );
  const measure = sms.trim() ? measureSmsText(buildNotificationSmsBody({ storeName, message: fillTemplate(sms, sample) })) : null;

  const problems: string[] = [];
  if (ownWords) {
    if (channels.includes("sms") && !sms.trim()) problems.push(tSafe("marketing.sendMessage.needSms", "Write the text"));
    if (channels.includes("email") && !(subject.trim() && bodyText.trim())) problems.push(tSafe("marketing.sendMessage.needEmail", "An email needs a subject and its words"));
    const unknown = [...new Set([sms, subject, bodyText].flatMap(unknownIn))];
    if (unknown.length > 0) {
      problems.push(
        tSafe("marketing.sendMessage.unknownBlanks", "{fields} cannot be filled in. You can use: {allowed}", {
          fields: unknown.map((name) => `{${name}}`).join(", "),
          allowed: allowed.map((name) => `{${name}}`).join(" "),
        }),
      );
    }
  } else if (channels.some(templateMissing)) {
    problems.push(tSafe("marketing.sendMessage.templateMissing", "This offer has no words for a channel you ticked"));
  }
  const ready = kind !== null && channels.length > 0 && problems.length === 0 && !sending;

  const send = async () => {
    if (!ready) return;
    setSending(true);
    setResults(null);
    try {
      const data = await apiClient.post<{ results: Result[] }>(
        "/api/marketing/messages",
        {
          customerId: customer.id,
          kind,
          channels,
          ...(ownWords
            ? {
                ...(channels.includes("sms") ? { sms: sms.trim() } : {}),
                ...(channels.includes("email") ? { emailSubject: subject.trim(), emailBody: bodyText.trim() } : {}),
              }
            : { templateId }),
        },
        { headers: { "Idempotency-Key": requestKey } },
      );
      setRequestKey(`message-${crypto.randomUUID()}`);
      setResults(data.results);
      const went = data.results.filter((result) => result.status !== "refused" && result.status !== "failed");
      if (went.length > 0) {
        window.dispatchEvent(new CustomEvent(CUSTOMER_MESSAGES_CHANGED, { detail: { customerId: customer.id } }));
        onSent?.();
      }
      if (went.length === data.results.length) {
        toast.success(tSafe("marketing.sendMessage.sent", "Message sent to {name}", { name: customer.name }));
        onOpenChange(false);
      } else if (went.length === 0) {
        toast.error(tSafe("marketing.sendMessage.notSent", "Nothing was sent"));
      }
    } catch (error) {
      if (isKeptRefusal(error)) setRequestKey(`message-${crypto.randomUUID()}`);
      toast.error(refusalMessage(error) ?? describeApiError(error, tSafe("marketing.sendMessage.failed", "The message was not sent")));
    } finally {
      setSending(false);
    }
  };

  const kindCard = (value: Kind, title: string, hint: string) => (
    <Button
      type="button"
      variant="secondary"
      role="radio"
      aria-checked={kind === value}
      onClick={() => setKind(value)}
      className={cn("h-auto flex-col items-start justify-start gap-0.5 whitespace-normal rounded-card p-3 text-start text-small", kind === value && "border-action bg-action-soft ring-1 ring-action")}
      data-testid={`send-message-kind-${value}`}
    >
      <span className="font-medium">{title}</span>
      <span className="text-caption font-normal text-ink-3">{hint}</span>
    </Button>
  );

  return (
    <Dialog open={open} onOpenChange={(next) => (sending ? null : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] grid-cols-1 overflow-y-auto sm:max-w-xl" data-testid="send-message-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("marketing.sendMessage.title", "Send {name} a message", { name: customer.name })}</DialogTitle>
          <DialogDescription>{tSafe("marketing.sendMessage.hint", "Choose what kind of message it is first: the rules differ.")}</DialogDescription>
        </DialogHeader>

        {!view ? (
          <div className="flex justify-center py-8">
            <Loader2 className="size-5 animate-spin" aria-label={tSafe("marketing.sendMessage.loading", "Loading")} />
          </div>
        ) : (
          <div className="grid gap-4 py-1">
            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={tSafe("marketing.sendMessage.kind", "Kind of message")}>
              {kindCard(
                "service",
                tSafe("marketing.sendMessage.service", "About their purchase or account"),
                tSafe("marketing.sendMessage.serviceHint", "For example \"The item you ordered has arrived\". No consent needed, but no offers in it."),
              )}
              {kindCard(
                "promotional",
                tSafe("marketing.sendMessage.offer", "An offer"),
                tSafe("marketing.sendMessage.offerHint", "Only on a channel they agreed to. Not in the quiet hours, and within the offer limits."),
              )}
            </div>
            {offer && !customer.isActive ? (
              <p className="text-status-danger-ink text-sm">{tSafe("marketing.sendMessage.archived", "This customer is archived: offers do not go to them.")}</p>
            ) : null}

            {kind ? (
              <>
                <div className="grid gap-2">
                  <Label required>{tSafe("marketing.sendMessage.channels", "Send by")}</Label>
                  {MESSAGE_CHANNELS.map((channel) => {
                    const why = blocked(channel);
                    const to = channel === "sms" ? customer.phone : customer.email;
                    return (
                      <label key={channel} className={cn("flex items-start gap-3 rounded-lg border p-3 text-sm", why && "opacity-70")}>
                        <Checkbox
                          checked={channels.includes(channel)}
                          disabled={why !== null}
                          aria-label={channel === "sms" ? tSafe("marketing.campaigns.channel.sms", "SMS") : tSafe("marketing.campaigns.channel.email", "Email")}
                          onCheckedChange={(checked) =>
                            setChannels((current) => MESSAGE_CHANNELS.filter((entry) => (entry === channel ? checked === true : current.includes(entry))))
                          }
                        />
                        <span className="grid gap-0.5">
                          <span className="flex items-center gap-1.5 font-medium">
                            {channel === "sms" ? <Smartphone className="size-4" aria-hidden /> : <Mail className="size-4" aria-hidden />}
                            {channel === "sms" ? tSafe("marketing.campaigns.channel.sms", "SMS") : tSafe("marketing.campaigns.channel.email", "Email")}
                            {to ? <span className="text-muted-foreground font-normal">{to}</span> : null}
                          </span>
                          {why ? <span className="text-status-warning-ink" data-testid={`send-message-block-${channel}`}>{reason(why)}</span> : null}
                        </span>
                      </label>
                    );
                  })}
                </div>

                {offer && templates.length > 0 ? (
                  <div className="grid gap-1.5">
                    <Label>{tSafe("marketing.sendMessage.template", "Words")}</Label>
                    <Select value={templateId} onValueChange={setTemplateId}>
                      <SelectTrigger className="w-full" aria-label={tSafe("marketing.sendMessage.template", "Words")}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={OWN_WORDS}>{tSafe("marketing.sendMessage.ownWords", "Write them here")}</SelectItem>
                        {templates.map((row) => (
                          <SelectItem key={row.id} value={row.id}>
                            {row.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ) : null}

                {ownWords ? (
                  <div className="grid gap-3">
                    {channels.includes("sms") ? (
                      <div className="grid gap-1.5">
                        <Label htmlFor="send-message-sms">{tSafe("marketing.sendMessage.sms", "Text")}</Label>
                        <Textarea id="send-message-sms" rows={3} maxLength={TEMPLATE_LIMITS.sms} value={sms} onChange={(event) => setSms(event.target.value)} />
                        {measure ? (
                          <p className="text-muted-foreground text-xs" data-testid="send-message-measure">
                            {tSafe("marketing.sendMessage.measure", "{characters} characters · {encoding} · {segments} SMS", {
                              characters: format.number(measure.characters),
                              encoding: measure.encoding === "UCS-2" ? "Unicode" : "GSM-7",
                              segments: format.number(measure.segments),
                            })}
                            {offer ? ` ${tSafe("marketing.sendMessage.optOutAdded", "(plus the opt-out line)")}` : ""}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                    {channels.includes("email") ? (
                      <>
                        <div className="grid gap-1.5">
                          <Label htmlFor="send-message-subject">{tSafe("marketing.sendMessage.subject", "Email subject")}</Label>
                          <Input id="send-message-subject" maxLength={TEMPLATE_LIMITS.emailSubject} value={subject} onChange={(event) => setSubject(event.target.value)} />
                        </div>
                        <div className="grid gap-1.5">
                          <Label htmlFor="send-message-body">{tSafe("marketing.sendMessage.body", "Email words")}</Label>
                          <Textarea id="send-message-body" rows={5} maxLength={TEMPLATE_LIMITS.emailBody} value={bodyText} onChange={(event) => setBodyText(event.target.value)} />
                        </div>
                      </>
                    ) : null}
                    {channels.length > 0 ? (
                      <p className="text-muted-foreground text-xs">
                        {tSafe("marketing.sendMessage.blanks", "You can use: {allowed}", { allowed: allowed.map((name) => `{${name}}`).join(" ") })}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {problems.length > 0 && channels.length > 0 ? (
                  <ul className="text-status-danger-ink grid gap-0.5 text-sm" data-testid="send-message-problems">
                    {problems.map((problem) => (
                      <li key={problem}>{problem}</li>
                    ))}
                  </ul>
                ) : null}

                {results ? (
                  <ul className="grid gap-1 text-sm" data-testid="send-message-results">
                    {results.map((result) => (
                      <li key={result.channel} className={result.status === "refused" || result.status === "failed" ? "text-status-danger-ink" : "text-status-success-ink"}>
                        {result.status === "refused" || result.status === "failed"
                          ? tSafe("marketing.sendMessage.channelRefused", "{channel}: not sent ({reason})", {
                              channel: result.channel === "sms" ? "SMS" : "Email",
                              reason: reason(result.reason) || result.status,
                            })
                          : tSafe("marketing.sendMessage.channelSent", "{channel}: sent to {to}", { channel: result.channel === "sms" ? "SMS" : "Email", to: result.to ?? "" })}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </>
            ) : null}
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="secondary" disabled={sending} onClick={() => onOpenChange(false)}>
            {tSafe("common.close", "Close")}
          </Button>
          <Button type="button" disabled={!ready || (offer && !customer.isActive)} onClick={() => void send()} data-testid="send-message-send">
            {sending ? <Loader2 className="size-4 animate-spin" /> : null}
            {tSafe("marketing.sendMessage.send", "Send")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

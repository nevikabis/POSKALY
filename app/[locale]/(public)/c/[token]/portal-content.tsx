"use client";

import { useState } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { Download } from "@/components/icons/i/download";
import { FileText } from "@/components/icons/i/file-text";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Star } from "@/components/icons/i/star";
import { Wallet } from "@/components/icons/i/wallet";
import { PublicStateCard } from "@/components/patterns/public-page";
import { PublicShopPage } from "@/components/port/public-shop-page";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { PortalAnswer, PortalSale, PortalView } from "@/lib/customers/feedback-values";
import { formatCurrency } from "@/lib/intl/money";
import type { ConsentChannel } from "@/lib/marketing/marketing-values";
import { useAppSettings } from "@/providers/app-settings-provider";

/** The page in place of the customer's own: a link that opens nothing, or too many reads from one address. */
export function PortalUnavailable({ reason }: { reason: "invalid" | "busy" }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { storeName } = useAppSettings();
  const business = storeName || tSafe("portal.theBusiness", "the business");
  return (
    <PublicShopPage>
      <div data-testid="portal-unavailable">
        <PublicStateCard
          kind={reason === "busy" ? "closed" : "not_found"}
          title={reason === "busy" ? tSafe("portal.busyTitle", "Please wait a moment") : tSafe("portal.invalidTitle", "This link does not work")}
          body={
            reason === "busy"
              ? tSafe("portal.busyText", "This page was opened too many times from here. Try again in a few minutes.")
              : tSafe(
                  "portal.invalidText",
                  "It may be out of date or replaced by a newer one. Your next receipt or message from {business} brings a new link, or ask the shop.",
                  { business },
                )
          }
        />
      </div>
    </PublicShopPage>
  );
}

/**
 * The customer's own page (CRM 2 P45): their points, what they owe, their
 * receipts and store credit, and the two things they may change themselves:
 * offers on each channel, and the language of their messages.
 */
export function PortalContent({ token, initial }: { token: string; initial: PortalView }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const locale = useLocale();
  const [view, setView] = useState<PortalView>(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const base = `/api/portal/${encodeURIComponent(token)}`;
  const money = (amount: number, currency = view.currency) => formatCurrency(amount, currency, locale);
  const day = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium" });

  const post = async (path: string, body: unknown, what: string) => {
    setBusy(what);
    setFailed(false);
    try {
      const response = await fetch(`${base}/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const answer = (await response.json().catch(() => null)) as { data?: PortalAnswer } | null;
      if (!response.ok || !answer?.data?.valid) throw new Error("refused");
      return answer.data;
    } catch {
      setFailed(true);
      return null;
    } finally {
      setBusy(null);
    }
  };

  const setConsent = async (channel: ConsentChannel, on: boolean) => {
    const next = await post("consent", { channel, to: on ? "subscribed" : "unsubscribed" }, channel);
    if (next) setView(next);
  };

  const setLanguage = async (language: string) => {
    const next = await post("language", { language }, "language");
    // The page itself in the language chosen: its own address with that prefix (the default's goes bare).
    if (next) window.location.assign(`/${language}/c/${encodeURIComponent(token)}`);
  };

  const languageName = (code: string) => {
    try {
      return new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code;
    } catch {
      return code;
    }
  };

  const saleRow = (sale: PortalSale, amount: number) => (
    <li key={sale.id} className="flex items-center justify-between gap-3 py-3 text-body">
      <div className="min-w-0">
        <p className="font-mono text-small">{sale.number}</p>
        <p className="text-small text-ink-2">{day(sale.soldAt)}</p>
      </div>
      <div className="flex items-center gap-2">
        <span className="font-medium tabular-nums">{money(amount, sale.currency)}</span>
        <a
          href={`${base}/receipts/${sale.id}`}
          target="_blank"
          rel="noopener"
          className="rounded-lg p-1 text-ink-3 outline-none hover:text-ink focus-visible:ring-[3px] focus-visible:ring-ring-soft"
          aria-label={tSafe("portal.receiptPdf", "Receipt {number} (PDF)", { number: sale.number })}
        >
          <Download className="h-4 w-4" aria-hidden />
        </a>
      </div>
    </li>
  );

  return (
    <PublicShopPage>
      <div className="flex flex-col gap-6" data-testid="portal">
        <header className="flex flex-col gap-1">
          <h1 className="text-title-1">{tSafe("portal.hello", "Hello, {name}", { name: view.customer.name })}</h1>
          <p className="text-body text-ink-2">
            {tSafe("portal.linkUntil", "This page is yours alone: do not pass the link on. It works until {date}.", { date: day(view.expiresAt) })}
          </p>
        </header>

        {view.loyalty ? (
          <section className="flex flex-col gap-1 border-y border-border py-4" data-testid="portal-points">
            <h2 className="flex items-center gap-2 text-title-3">
              <Star className="size-4 text-status-warning-ink" aria-hidden />
              {tSafe("portal.points.title", "Your points")}
            </h2>
            <p className="text-figure-l tabular-nums">{format.number(view.loyalty.balance)}</p>
            <p className="text-small text-ink-2">{tSafe("portal.points.worth", "Worth {amount} at the till", { amount: money(view.loyalty.value) })}</p>
            {view.loyalty.tier ? <p className="text-small">{tSafe("portal.points.tier", "Your tier: {tier}", { tier: view.loyalty.tier })}</p> : null}
            {view.loyalty.expiresAt ? (
              <p className="text-small text-status-warning-ink">
                {tSafe("portal.points.expires", "Your points expire on {date} unless you buy or use some before then.", { date: day(view.loyalty.expiresAt) })}
              </p>
            ) : null}
          </section>
        ) : null}

        <section className="flex flex-col gap-2" data-testid="portal-due">
          <h2 className="flex items-center gap-2 text-title-3">
            <FileText className="size-4" aria-hidden />
            {tSafe("portal.due.title", "What you owe")}
          </h2>
          <p className="text-figure-l tabular-nums">{money(view.due.amount)}</p>
          {view.due.sales.length > 0 ? (
            <>
              <p className="text-small text-ink-2">{tSafe("portal.due.sales", "Still to pay on these sales:")}</p>
              <ul className="divide-y divide-border border-y border-border">{view.due.sales.map((sale) => saleRow(sale, sale.due))}</ul>
            </>
          ) : view.due.amount <= 0 ? (
            <p className="text-small text-ink-2">{tSafe("portal.due.none", "You owe nothing. Thank you!")}</p>
          ) : null}
          <a href={`${base}/statement`} target="_blank" rel="noopener" className="inline-flex items-center gap-1.5 text-body font-medium text-action-ink hover:underline">
            <Download className="size-4" aria-hidden />
            {tSafe("portal.due.statement", "Your statement (PDF)")}
          </a>
        </section>

        {view.storeCredit.balance > 0 || view.storeCredit.lots.length > 0 ? (
          <section className="flex flex-col gap-2" data-testid="portal-store-credit">
            <h2 className="flex items-center gap-2 text-title-3">
              <Wallet className="size-4" aria-hidden />
              {tSafe("portal.storeCredit.title", "Your store credit")}
            </h2>
            <p className="text-figure-l tabular-nums">{money(view.storeCredit.balance)}</p>
            <ul className="flex flex-col gap-1 text-small text-ink-2">
              {view.storeCredit.lots.map((lot, index) => (
                <li key={index} className="flex justify-between gap-3">
                  <span className="tabular-nums">{money(lot.remaining, lot.currency)}</span>
                  <span>
                    {lot.expiresAt
                      ? tSafe("portal.storeCredit.until", "use by {date}", { date: day(lot.expiresAt) })
                      : tSafe("portal.storeCredit.noEnd", "no last day")}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section className="flex flex-col gap-2" data-testid="portal-receipts">
          <div className="flex flex-col gap-1">
            <h2 className="text-title-3">{tSafe("portal.receipts.title", "Your receipts")}</h2>
            <p className="text-small text-ink-2">{tSafe("portal.receipts.hint", "Your last {count} purchases. Tap one for its receipt.", { count: view.receipts.length })}</p>
          </div>
          {view.receipts.length > 0 ? (
            <ul className="divide-y divide-border border-y border-border">{view.receipts.map((sale) => saleRow(sale, sale.total))}</ul>
          ) : (
            <p className="text-small text-ink-2">{tSafe("portal.receipts.none", "No purchases yet.")}</p>
          )}
        </section>

        <section className="flex flex-col gap-4" data-testid="portal-settings">
          <div className="flex flex-col gap-1">
            <h2 className="text-title-3">{tSafe("portal.settings.title", "Your choices")}</h2>
            <p className="text-small text-ink-2">
              {tSafe("portal.settings.hint", "Receipts and messages about your own purchases always come. Offers come only if you want them.")}
            </p>
          </div>
          {(["sms", "email"] as const).map((channel) => {
            const consent = view.consent[channel];
            const on = consent.state === "subscribed";
            const label = channel === "sms" ? tSafe("portal.settings.offersSms", "Offers by SMS") : tSafe("portal.settings.offersEmail", "Offers by email");
            return (
              <div key={channel} className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-body font-medium">{label}</p>
                  {!consent.hasAddress ? (
                    <p className="text-small text-ink-2">
                      {channel === "sms"
                        ? tSafe("portal.settings.noPhone", "The shop has no phone number for you.")
                        : tSafe("portal.settings.noEmail", "The shop has no email address for you.")}
                    </p>
                  ) : consent.state === "invalid" ? (
                    <p className="text-small text-ink-2">{tSafe("portal.settings.notWorking", "Messages there do not arrive. Ask the shop to update it.")}</p>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  {busy === channel ? <Loader2 className="size-4 animate-spin text-ink-3" aria-hidden /> : null}
                  <Switch
                    checked={on}
                    aria-label={label}
                    disabled={busy !== null || !consent.hasAddress || consent.state === "invalid"}
                    onCheckedChange={(next) => void setConsent(channel, next)}
                    data-testid={`portal-consent-${channel}`}
                  />
                </div>
              </div>
            );
          })}
          {view.languages.length > 1 ? (
            <div className="flex items-center justify-between gap-3">
              <p className="text-body font-medium">{tSafe("portal.settings.language", "Language of your messages")}</p>
              <NativeSelect
                value={view.customer.language ?? ""}
                disabled={busy !== null}
                onChange={(event) => void setLanguage(event.target.value)}
                aria-label={tSafe("portal.settings.language", "Language of your messages")}
                className="w-40"
              >
                <option value="" disabled>
                  {tSafe("portal.settings.languageDefault", "The shop's language")}
                </option>
                {view.languages.map((code) => (
                  <option key={code} value={code}>
                    {languageName(code)}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ) : null}
          {failed ? (
            <p className="text-small text-status-danger-ink" role="alert">
              {tSafe("portal.settings.failed", "That did not save. Please try again in a moment.")}
            </p>
          ) : null}
        </section>
      </div>
    </PublicShopPage>
  );
}

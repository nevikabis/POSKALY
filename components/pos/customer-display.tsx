"use client";

import * as React from "react";
import { useLocale, useTranslations } from "next-intl";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { Maximize } from "@/components/icons/i/maximize";
import { Monitor } from "@/components/icons/i/monitor";
import { Package } from "@/components/icons/i/package";
import { CustomerBadges } from "@/components/customers/customer-badges";
import { AppImage } from "@/components/ui/app-image";
import { Button } from "@/components/ui/button";
import { useHydrated } from "@/hooks/use-client-value";
import { useFullscreen } from "@/hooks/use-fullscreen";
import { formatCurrency } from "@/lib/intl/money";
import {
  changedLineId,
  customerDisplayChannelName,
  formatDisplayQuantity,
  isCustomerDisplayMessage,
  type CustomerDisplayLine,
  type CustomerDisplayMessage,
  type CustomerDisplayView,
} from "@/lib/pos/customer-display";
import { cn } from "@/lib/utils";
import { useAppSettings } from "@/providers/app-settings-provider";
import { screenImage } from "@/lib/branding/brand-image";
import { useAppTheme } from "@/providers/theme-provider";

type SaleView = Extract<CustomerDisplayView, { phase: "sale" }>;
type PaidView = Extract<CustomerDisplayView, { phase: "paid" }>;

/** How long a line just added or changed stays marked. */
const HIGHLIGHT_MS = 1600;

/**
 * The screen facing the customer (lib/pos/customer-display.ts): the till's
 * window for `registerId` sends what to show; this window only listens. Idle,
 * it shows the business; during a sale, the lines and the money; once paid,
 * what was paid and the change.
 */
export function CustomerDisplay({ registerId }: { registerId: string | null }) {
  const t = useTranslations("pos.customerDisplay");
  const hydrated = useHydrated();
  const [view, setView] = React.useState<CustomerDisplayView>({ phase: "idle" });
  // The line the cashier just rang up or changed (`at` tells a second change of the same line apart).
  const [highlight, setHighlight] = React.useState<{ id: string; at: number } | null>(null);
  const linesRef = React.useRef<CustomerDisplayLine[]>([]);
  const { isFullscreen, toggleFullscreen } = useFullscreen();
  const supported = !hydrated || typeof BroadcastChannel !== "undefined";

  React.useEffect(() => {
    if (!registerId || typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(customerDisplayChannelName(registerId));
    channel.onmessage = (event: MessageEvent) => {
      const message = event.data;
      if (!isCustomerDisplayMessage(message) || message.type === "hello") return;
      const next: CustomerDisplayView = message.type === "bye" ? { phase: "idle" } : message.view;
      const nextLines = next.phase === "sale" ? next.lines : [];
      const changed = changedLineId(linesRef.current, nextLines);
      linesRef.current = nextLines;
      setView(next);
      if (changed) setHighlight({ id: changed, at: Date.now() });
    };
    channel.postMessage({ type: "hello" } satisfies CustomerDisplayMessage);
    return () => channel.close();
  }, [registerId]);

  // Brought into sight, and marked for a moment.
  React.useEffect(() => {
    if (!highlight) return;
    document.getElementById(`display-line-${highlight.id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    const timer = window.setTimeout(() => setHighlight(null), HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [highlight]);
  const highlightId = highlight?.id ?? null;

  return (
    <main
      className={cn("flex h-svh flex-col overflow-hidden bg-background text-foreground select-none", isFullscreen && "cursor-none")}
      onDoubleClick={() => void toggleFullscreen()}
    >
      <header className="flex shrink-0 items-center justify-between gap-6 border-b border-border/60 px-6 py-4 sm:px-10">
        <DisplayBrand size="small" />
        {view.phase === "sale" && view.customerName ? (
          <div className="flex min-w-0 items-center gap-3">
            <p className="truncate text-lg font-medium text-muted-foreground xl:text-xl">{t("hello", { name: view.customerName })}</p>
            {/* The tier only, never the group (CRM P6). */}
            <CustomerBadges tier={view.customerTier} audience="customer" className="shrink-0 text-base" />
          </div>
        ) : (
          <DisplayClock />
        )}
      </header>

      <div className="min-h-0 flex-1">
        {!registerId || !supported ? (
          <Notice text={!registerId ? t("noRegister") : t("unsupported")} />
        ) : view.phase === "sale" ? (
          <SaleScreen view={view} highlightId={highlightId} />
        ) : view.phase === "paid" ? (
          <PaidScreen view={view} />
        ) : (
          <IdleScreen />
        )}
      </div>

      {!isFullscreen ? (
        <footer className="flex shrink-0 items-center justify-between gap-4 border-t border-border/60 bg-muted/30 px-6 py-2.5 text-sm text-muted-foreground sm:px-10">
          <span className="min-w-0 truncate">{t("fullScreenHint")}</span>
          <Button variant="outline" size="sm" className="shrink-0 gap-1.5" onClick={() => void toggleFullscreen()}>
            <Maximize className="h-4 w-4" />
            {t("fullScreen")}
          </Button>
        </footer>
      ) : null}
    </main>
  );
}

function SaleScreen({ view, highlightId }: { view: SaleView; highlightId: string | null }) {
  const t = useTranslations("pos.customerDisplay");
  const tOffer = useTranslations("pos.promotion");
  const fp = (amount: number) => formatCurrency(amount, view.currency);
  const saved = view.lineDiscount + view.discount;
  // CRM 2 P42: the automatic offers on rows of their own, out of the item discounts they are part of.
  const offers = view.offers ?? [];
  const itemDiscounts = Math.round((view.lineDiscount - offers.reduce((sum, offer) => sum + offer.amount, 0)) * 100) / 100;

  return (
    <div className="grid h-full min-h-0 grid-rows-[minmax(0,1fr)_auto] xl:grid-cols-[minmax(0,1fr)_minmax(340px,440px)] xl:grid-rows-1">
      <section className="flex min-h-0 flex-col">
        <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_5rem_7.5rem_8.5rem] gap-4 border-b border-border/60 px-6 py-3 text-small font-medium text-muted-foreground sm:px-10 xl:grid-cols-[minmax(0,1fr)_6rem_9rem_10rem]">
          <span>{t("item")}</span>
          <span className="text-center">{t("qty")}</span>
          <span className="text-end">{t("price")}</span>
          <span className="text-end">{t("amount")}</span>
        </div>
        <ol className="min-h-0 flex-1 divide-y divide-border/50 overflow-y-auto">
          {view.lines.map((line) => (
            <li
              key={line.id}
              id={`display-line-${line.id}`}
              className={cn(
                "grid grid-cols-[minmax(0,1fr)_5rem_7.5rem_8.5rem] items-center gap-4 px-6 py-3 transition-colors duration-700 sm:px-10 xl:grid-cols-[minmax(0,1fr)_6rem_9rem_10rem]",
                highlightId === line.id && "bg-primary/10",
              )}
            >
              <div className="flex min-w-0 items-center gap-4">
                {line.image ? (
                  <div className="h-14 w-14 shrink-0 overflow-hidden rounded-xl bg-muted">
                    <AppImage src={line.image} alt="" width={56} height={56} className="h-full w-full object-cover" />
                  </div>
                ) : (
                  <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-muted/50">
                    <Package className="h-6 w-6 text-muted-foreground/30" />
                  </div>
                )}
                <div className="min-w-0">
                  <p className="line-clamp-2 text-lg font-medium leading-snug xl:text-xl">{line.name}</p>
                  {line.variantName ? <p className="truncate text-sm text-muted-foreground">{line.variantName}</p> : null}
                  {line.offer ? (
                    <p className="text-sm font-medium text-violet-700 tabular-nums dark:text-violet-300" data-testid="display-line-offer">
                      {tOffer("lineOff", { label: line.offer, amount: fp(line.discount) })}
                    </p>
                  ) : line.discount > 0 ? (
                    <p className="text-sm font-medium text-emerald-600 tabular-nums dark:text-emerald-400">{t("lineDiscount", { amount: fp(line.discount) })}</p>
                  ) : null}
                </div>
              </div>
              <span className="text-center text-lg font-semibold tabular-nums xl:text-xl">
                {formatDisplayQuantity(line.quantity, line.decimals)}
                {line.unitSymbol && line.decimals > 0 ? <span className="ms-1 text-sm font-normal text-muted-foreground">{line.unitSymbol}</span> : null}
              </span>
              <span className="text-end text-base tabular-nums text-muted-foreground xl:text-lg">{fp(line.price)}</span>
              <span className="text-end text-lg font-semibold tabular-nums xl:text-xl">{fp(line.amount)}</span>
            </li>
          ))}
        </ol>
      </section>

      <aside className="flex flex-col justify-end gap-3 border-t border-border/60 bg-muted/30 px-6 py-5 sm:px-10 xl:border-s xl:border-t-0 xl:px-8 xl:py-8">
        <p className="text-sm text-muted-foreground">{t("summary", { items: view.lines.length, units: view.units })}</p>
        <Row label={t("subtotal")} value={fp(view.subtotal)} />
        {offers.map((offer, index) => (
          <Row key={`${index}-${offer.label}`}label={offer.label} value={`−${fp(offer.amount)}`} tone="saving" />
        ))}
        {itemDiscounts > 0 ? <Row label={t("itemDiscounts")} value={`−${fp(itemDiscounts)}`} tone="saving" /> : null}
        {view.discount > 0 ? <Row label={t("discount")} value={`−${fp(view.discount)}`} tone="saving" /> : null}
        {view.tax > 0 || view.taxMode === "exempt" ? (
          <Row label={view.taxMode === "exempt" ? t("taxExempt") : view.taxMode === "included" ? t("taxIncluded") : t("tax")} value={fp(view.tax)} />
        ) : null}
        <div className={cn("mt-2 rounded-2xl border px-5 py-4 transition-colors", view.paying ? "border-primary/40 bg-primary/10" : "border-border/60 bg-card")}>
          <p className={cn("text-small font-medium", view.paying ? "text-action-ink" : "text-muted-foreground")}>
            {view.paying ? t("toPay") : t("total")}
          </p>
          <p className="mt-1 text-4xl font-bold tabular-nums tracking-tight xl:text-5xl">{fp(view.total)}</p>
          {view.paying ? <p className="mt-2 text-sm text-muted-foreground motion-safe:animate-pulse">{t("paying")}</p> : null}
        </div>
        {saved > 0 ? <p className="text-center text-base font-semibold text-status-success-ink">{t("youSave", { amount: fp(saved) })}</p> : null}
      </aside>
    </div>
  );
}

function PaidScreen({ view }: { view: PaidView }) {
  const t = useTranslations("pos.customerDisplay");
  const fp = (amount: number) => formatCurrency(amount, view.currency);

  return (
    <div className="flex h-full items-center justify-center overflow-y-auto p-6">
      <div className="w-full max-w-lg text-center animate-in fade-in zoom-in-95 duration-300">
        <CheckCircle2 className="mx-auto h-20 w-20 text-status-success" strokeWidth={1.5} />
        <h1 className="mt-4 text-4xl font-bold tracking-tight xl:text-5xl">{t("thanks")}</h1>
        <div className="mt-8 space-y-3 rounded-2xl border border-border/60 bg-card px-6 py-5 text-start">
          <Row label={t("total")} value={fp(view.total)} strong />
          {view.payments.map((payment, index) => (
            <Row key={`${payment.label}-${index}`} label={payment.label} value={fp(payment.amount)} />
          ))}
          {view.change > 0 ? (
            <div className="flex items-baseline justify-between gap-4 border-t border-border/60 pt-3">
              <span className="text-lg font-semibold">{t("change")}</span>
              <span className="text-4xl font-bold tabular-nums text-status-success-ink">{fp(view.change)}</span>
            </div>
          ) : null}
          {view.due > 0 ? (
            <div className="flex items-baseline justify-between gap-4 border-t border-border/60 pt-3 text-status-warning-ink">
              <span className="text-lg font-semibold">{view.dueKind === "credit" ? t("onAccount") : t("balanceDue")}</span>
              <span className="text-2xl font-bold tabular-nums">{fp(view.due)}</span>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function IdleScreen() {
  const t = useTranslations("pos.customerDisplay");
  return (
    <div className="flex h-full flex-col items-center justify-center gap-6 p-6 text-center">
      <DisplayBrand size="large" />
      <p className="text-2xl text-muted-foreground xl:text-3xl">{t("welcome")}</p>
    </div>
  );
}

function Notice({ text }: { text: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
      <Monitor className="h-12 w-12 text-muted-foreground/40" />
      <p className="max-w-md text-lg text-muted-foreground">{text}</p>
    </div>
  );
}

function Row({ label, value, tone, strong }: { label: string; value: string; tone?: "saving"; strong?: boolean }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-4 text-lg", tone === "saving" && "text-status-success-ink", strong && "font-semibold")}>
      <span className={cn("min-w-0 truncate", !tone && !strong && "text-muted-foreground")}>{label}</span>
      <span className="shrink-0 font-semibold tabular-nums">{value}</span>
    </div>
  );
}

/** The business's logo, or its initial and name, from the public settings (as the sign-in page shows them). */
function DisplayBrand({ size }: { size: "small" | "large" }) {
  const { storeName, logoUrl, darkModeLogoUrl, logoVectorUrl, darkModeLogoVectorUrl } = useAppSettings();
  const { theme } = useAppTheme();
  // SVG logos (RC-4): drawn from the vector where there is one, as the sign-in page does.
  const light = screenImage(logoUrl, logoVectorUrl);
  const logo = theme === "dark" ? screenImage(darkModeLogoUrl, darkModeLogoVectorUrl) || light : light;
  const large = size === "large";

  if (logo) {
    return (
      <AppImage
        src={logo}
        alt={storeName}
        width={large ? 320 : 160}
        height={large ? 96 : 48}
        className={cn("object-contain", large ? "h-24 w-80" : "h-10 w-36 object-left")}
        priority
      />
    );
  }
  return (
    <div className={cn("flex min-w-0 items-center gap-3", large && "flex-col gap-4")}>
      <div
        className={cn("grid shrink-0 place-items-center rounded-xl bg-primary/10 font-bold text-action-ink", large ? "size-20 text-4xl" : "size-10 text-lg")}
        aria-hidden="true"
      >
        {storeName.slice(0, 1).toUpperCase()}
      </div>
      <span className={cn("truncate font-semibold", large ? "text-4xl xl:text-5xl" : "text-lg")}>{storeName}</span>
    </div>
  );
}

/** The time and date, in the page's language; drawn after hydration, so the server's clock never shows. */
function DisplayClock() {
  const locale = useLocale();
  const hydrated = useHydrated();
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  if (!hydrated) return null;
  return (
    <p className="shrink-0 text-end tabular-nums">
      <span className="block text-xl font-semibold xl:text-2xl">{new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(now)}</span>
      <span className="block text-sm text-muted-foreground">{new Intl.DateTimeFormat(locale, { dateStyle: "full" }).format(now)}</span>
    </p>
  );
}

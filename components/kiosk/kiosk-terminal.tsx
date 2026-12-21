"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Accessibility } from "@/components/icons/i/accessibility";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { Minus } from "@/components/icons/i/minus";
import { Package } from "@/components/icons/i/package";
import { Plus } from "@/components/icons/i/plus";
import { Printer } from "@/components/icons/i/printer";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { ShoppingCart } from "@/components/icons/i/shopping-cart";
import { useTranslations } from "next-intl";
import { localeConfig, type Locale } from "@/config/i18n.config";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { AppImage } from "@/components/ui/app-image";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PairScreenCard } from "@/components/patterns/pair-screen-card";
import { cn } from "@/lib/utils";
import { renderKioskTicket } from "@/lib/kiosk/kiosk-ticket";
import { kioskSessionIsIdle } from "@/lib/kiosk/session";
import { buildLocalePath, LOCALE_COOKIE_NAME } from "@/lib/i18n/locale-prefix";
import type { KioskCatalogDto, KioskOrderSummaryDto, KioskQuoteDto } from "@/lib/kiosk/contracts";

type Stage = "pair" | "start" | "catalog" | "product" | "cart" | "success" | "unknown" | "unavailable";
type CartLine = { productId: string; variantId?: string; qty: number };
type Heartbeat = { kind: "order" | "board"; enabled: boolean; defaultLocale: string; branchName?: string; idleSeconds?: number; ticketFooter?: string };
type PendingOrder = { clientRequestId: string; lines: CartLine[]; customerName: string };
type ApiEnvelope<T> = { success: true; data: T } | { success: false; code?: string; message?: string };

const PENDING_KEY = "posify.kiosk.pending-order.v1";
const SUCCESS_SECONDS = 15;

function money(value: number, currency: string, locale: string) {
  return new Intl.NumberFormat(locale, { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: init?.body ? { "Content-Type": "application/json", ...init.headers } : init?.headers,
    ...init,
  });
  const body = await response.json().catch(() => null) as ApiEnvelope<T> | null;
  if (!response.ok || !body || !body.success) {
    const error = new Error(body && "message" in body ? body.message || "KIOSK_REQUEST_FAILED" : "KIOSK_REQUEST_FAILED") as Error & { code?: string; status?: number };
    error.code = body && "code" in body ? body.code : undefined;
    error.status = response.status;
    throw error;
  }
  return body.data;
}

function storedPending(): PendingOrder | null {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingOrder;
    if (!parsed || !Array.isArray(parsed.lines) || typeof parsed.clientRequestId !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

function savePending(value: PendingOrder | null) {
  if (value) sessionStorage.setItem(PENDING_KEY, JSON.stringify(value));
  else sessionStorage.removeItem(PENDING_KEY);
}

export function KioskTerminal(props: {
  initialLocale: Locale;
  enabledLocales: Locale[];
  defaultLocale: Locale;
  brand: { name: string; logoUrl?: string | null };
}) {
  const t = useTranslations("kioskScreen");
  const [stage, setStage] = useState<Stage>("pair");
  const [locale, setLocale] = useState<Locale>(props.initialLocale);
  const [device, setDevice] = useState<Heartbeat | null>(null);
  const [catalog, setCatalog] = useState<KioskCatalogDto | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customerName, setCustomerName] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const [selectedVariantId, setSelectedVariantId] = useState<string | undefined>();
  const [productQty, setProductQty] = useState(1);
  const [order, setOrder] = useState<KioskOrderSummaryDto | null>(null);
  const [quote, setQuote] = useState<KioskQuoteDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [largeText, setLargeText] = useState(false);
  const [reachMode, setReachMode] = useState(false);
  const [idleWarning, setIdleWarning] = useState(false);
  const [successTimerVersion, setSuccessTimerVersion] = useState(0);
  // Set the timestamp from an event/effect, never during React render.
  const idleAt = useRef(0);
  const stopHeartbeat = useRef(false);

  const chooseLanguage = useCallback((next: Locale) => {
    setLocale(next);
    // The proxy uses this cookie when a store's default locale has no prefix.
    document.cookie = `${LOCALE_COOKIE_NAME}=${encodeURIComponent(next)}; path=/; samesite=lax`;
    window.location.assign(buildLocalePath(next, "/kiosk", props.defaultLocale));
  }, [props.defaultLocale]);

  const reset = useCallback((options: { keepPairing?: boolean } = {}) => {
    savePending(null);
    setCart([]);
    setCustomerName("");
    setQuote(null);
    setOrder(null);
    setCategoryId(null);
    setSelectedProductId(null);
    setSelectedVariantId(undefined);
    setProductQty(1);
    setNotice(null);
    setLargeText(false);
    setReachMode(false);
    setIdleWarning(false);
    if (device?.defaultLocale && localeConfig[device.defaultLocale as Locale]) {
      const defaultLocale = device.defaultLocale as Locale;
      if (defaultLocale !== locale) {
        chooseLanguage(defaultLocale);
        return;
      }
      setLocale(defaultLocale);
    }
    setStage(options.keepPairing ? "pair" : "start");
  }, [chooseLanguage, device?.defaultLocale, locale]);

  const loadCatalog = useCallback(async () => {
    const result = await api<KioskCatalogDto>("/api/kiosk/catalog");
    setCatalog(result);
    return result;
  }, []);

  const recoverPending = useCallback(async (pending: PendingOrder) => {
    setStage("unknown");
    setNotice(null);
    try {
      const result = await api<{ order: KioskOrderSummaryDto }>(`/api/kiosk/orders/by-request/${encodeURIComponent(pending.clientRequestId)}`);
      savePending(null);
      setOrder(result.order);
      setCart([]);
      setCustomerName("");
      setStage("success");
    } catch (error) {
      const typed = error as Error & { status?: number; code?: string };
      // A 404 after a lost response is deliberately not a rejection: the
      // transaction may still be committing. Keep the neutral recovery view.
      if (typed.status === 401 || typed.code === "KIOSK_DEVICE_INVALID") {
        stopHeartbeat.current = true;
        reset({ keepPairing: true });
      }
    }
  }, [reset]);

  const heartbeat = useCallback(async () => {
    if (stopHeartbeat.current) return;
    try {
      const current = await api<Heartbeat>("/api/kiosk/heartbeat");
      setDevice(current);
      if (current.kind !== "order") {
        setStage("unavailable");
        return;
      }
      const pending = storedPending();
      if (pending) {
        await recoverPending(pending);
      } else if (!current.enabled) {
        setStage("unavailable");
      } else {
        setStage((previous) => previous === "pair" || previous === "unavailable" ? "start" : previous);
      }
    } catch (error) {
      const typed = error as Error & { status?: number; code?: string };
      if (typed.status === 401 || typed.code === "KIOSK_DEVICE_INVALID") {
        stopHeartbeat.current = true;
        reset({ keepPairing: true });
      }
    }
  }, [recoverPending, reset]);

  useEffect(() => {
    void heartbeat();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void heartbeat();
    }, 30_000);
    const visible = () => { if (document.visibilityState === "visible") void heartbeat(); };
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [heartbeat]);

  useEffect(() => {
    if (!["catalog", "product", "cart"].includes(stage)) return;
    if (!idleAt.current) idleAt.current = Date.now();
    const touched = () => { idleAt.current = Date.now(); setIdleWarning(false); };
    window.addEventListener("pointerdown", touched, { passive: true });
    window.addEventListener("keydown", touched);
    const timer = window.setInterval(() => {
      const idleSeconds = device?.idleSeconds ?? 90;
      if (kioskSessionIsIdle({ lastActivityAt: idleAt.current, idleSeconds }) && !storedPending()) {
        reset();
      } else if (Date.now() - idleAt.current >= Math.max(20, idleSeconds - 10) * 1_000) {
        setIdleWarning(true);
      }
    }, 1_000);
    return () => {
      window.removeEventListener("pointerdown", touched);
      window.removeEventListener("keydown", touched);
      window.clearInterval(timer);
    };
  }, [device?.idleSeconds, reset, stage]);

  useEffect(() => {
    if (stage !== "success" || !order) return;
    const timer = window.setTimeout(() => reset(), SUCCESS_SECONDS * 1000);
    return () => window.clearTimeout(timer);
  }, [order, reset, stage, successTimerVersion]);

  const products = useMemo(() => {
    const all = catalog?.products ?? [];
    return categoryId ? all.filter((product) => product.categoryId === categoryId) : all;
  }, [catalog?.products, categoryId]);
  const selected = catalog?.products.find((product) => product.id === selectedProductId) ?? null;
  const cartCount = cart.reduce((total, line) => total + line.qty, 0);
  const displayedTotal = quote?.total ?? cart.reduce((total, line) => {
    const product = catalog?.products.find((entry) => entry.id === line.productId);
    const variant = product?.variants.find((entry) => entry.id === line.variantId);
    return total + (variant?.price ?? product?.price ?? 0) * line.qty;
  }, 0);
  const currency = quote?.currency ?? catalog?.currency ?? "USD";

  const begin = async () => {
    setBusy(true);
    setNotice(null);
    try {
      await loadCatalog();
      idleAt.current = Date.now();
      setStage("catalog");
    } catch {
      setNotice(t("catalogUnavailable"));
    } finally {
      setBusy(false);
    }
  };

  const pair = async (pairCode: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const paired = await api<{ kind: "order" | "board"; defaultLocale: string }>("/api/kiosk/pair", { method: "POST", body: JSON.stringify({ code: pairCode }) });
      stopHeartbeat.current = false;
      if (localeConfig[paired.defaultLocale as Locale] && paired.defaultLocale !== locale) {
        chooseLanguage(paired.defaultLocale as Locale);
        return;
      }
      await heartbeat();
    } catch {
      setNotice(t("pairingFailed"));
    } finally {
      setBusy(false);
    }
  };

  const openProduct = (id: string) => {
    const product = catalog?.products.find((entry) => entry.id === id);
    if (!product || !product.available) return;
    setSelectedProductId(id);
    setSelectedVariantId(product.variants.length === 1 ? product.variants[0]?.id : undefined);
    setProductQty(1);
    setStage("product");
  };

  const addProduct = () => {
    if (!selected || !selected.available || (selected.variants.length > 0 && !selectedVariantId)) return;
    const key = `${selected.id}:${selectedVariantId ?? ""}`;
    setCart((current) => {
      const found = current.find((line) => `${line.productId}:${line.variantId ?? ""}` === key);
      if (found) return current.map((line) => line === found ? { ...line, qty: Math.min(99, line.qty + productQty) } : line);
      return [...current, { productId: selected.id, ...(selectedVariantId ? { variantId: selectedVariantId } : {}), qty: productQty }];
    });
    setQuote(null);
    setStage("catalog");
  };

  const changeCart = (key: string, delta: number) => {
    setCart((current) => current.flatMap((line) => {
      if (`${line.productId}:${line.variantId ?? ""}` !== key) return [line];
      const qty = line.qty + delta;
      return qty > 0 ? [{ ...line, qty: Math.min(99, qty) }] : [];
    }));
    setQuote(null);
  };

  const refreshQuote = async () => {
    if (cart.length === 0) return;
    setBusy(true);
    setNotice(null);
    try {
      setQuote(await api<KioskQuoteDto>("/api/kiosk/quote", { method: "POST", body: JSON.stringify({ lines: cart }) }));
    } catch {
      setNotice(t("quoteUnavailable"));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (saved?: PendingOrder) => {
    if (!saved && cart.length === 0) return;
    // A retry reuses the exact saved key and payload.  It must never mint a
    // second request just because the first response was lost in transit.
    const pending = saved ?? { clientRequestId: crypto.randomUUID(), lines: cart, customerName };
    savePending(pending);
    setStage("unknown");
    setBusy(true);
    setNotice(null);
    try {
      const result = await api<{ order: KioskOrderSummaryDto }>("/api/kiosk/orders", {
        method: "POST",
        body: JSON.stringify({ clientRequestId: pending.clientRequestId, lines: pending.lines, ...(pending.customerName.trim() ? { customerName: pending.customerName } : {}) }),
      });
      savePending(null);
      setOrder(result.order);
      setCart([]);
      setCustomerName("");
      setStage("success");
    } catch (error) {
      const typed = error as Error & { status?: number; code?: string };
      // A definite validation/rejection can return the customer to the cart;
      // timeouts and 5xx remain unknown until by-request says otherwise.
      if (typed.status && typed.status >= 400 && typed.status < 500 && typed.status !== 401 && typed.status !== 429) {
        savePending(null);
        setStage("cart");
        setNotice(t("orderRejected"));
      }
    } finally {
      setBusy(false);
    }
  };

  const ticket = order ? renderKioskTicket({
    ticket: order.ticket,
    businessDate: order.businessDate,
    branchName: device?.branchName || props.brand.name,
    number: order.number,
    lines: order.lines,
    estimatedTotal: order.estimatedTotal,
    currency: order.currency,
    footer: device?.ticketFooter,
    labels: { estimatedTotal: t("estimatedTotal"), payAtCounter: t("payAtCounter"), orderNumber: t("orderNumber") },
  }) : null;

  return (
    <main className={cn("min-h-svh bg-muted/30 p-4 sm:p-8", largeText && "text-lg", reachMode && "pb-32")}>
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
        <header className="flex items-center justify-between gap-3" aria-label={props.brand.name}>
          <div className="flex items-center gap-3">
            {props.brand.logoUrl ? <img src={props.brand.logoUrl} alt={props.brand.name} className="h-11 max-w-44 object-contain" /> : <span className="text-xl font-semibold">{props.brand.name}</span>}
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="icon-lg" className="size-14" aria-label={t("accessibility")} onClick={() => setLargeText((value) => !value)}><Accessibility /></Button>
            <Button type="button" variant="outline" size="icon-lg" className="size-14" aria-label={t("reachMode")} onClick={() => setReachMode((value) => !value)}>↕</Button>
            {stage !== "pair" && stage !== "unknown" && stage !== "success" ? <Button type="button" variant="outline" size="lg" className="min-h-14" onClick={() => setStage("cart")} aria-label={t("cart")}><ShoppingCart />{cartCount}</Button> : null}
          </div>
        </header>

        {notice && stage !== "pair" ? <p role="status" className="rounded-md bg-status-warning-soft p-4 text-amber-950 dark:text-amber-50">{notice}</p> : null}
        {idleWarning && ["catalog", "product", "cart"].includes(stage) ? <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-status-warning-soft p-4 text-amber-950 dark:text-amber-50"><span>{t("sessionEnding")}</span><Button type="button" variant="outline" className="min-h-14" onClick={() => { idleAt.current = Date.now(); setIdleWarning(false); }}>{t("keepOrdering")}</Button></div> : null}

        {stage === "pair" ? <div className="flex min-h-[calc(100svh-8rem)] items-center justify-center"><PairScreenCard screen={t("screenName")} help={t("pairDescription")} busy={busy} error={notice ?? undefined} language={props.enabledLocales.length > 1 ? <LanguageButtons current={locale} enabled={props.enabledLocales} onSelect={chooseLanguage} quiet /> : undefined} onPair={(code) => void pair(code)} /></div> : null}

        {stage === "start" ? <Card className="mx-auto w-full max-w-xl text-center"><CardHeader><CardTitle className="text-3xl">{t("welcome")}</CardTitle><p className="text-muted-foreground">{t("startDescription")}</p></CardHeader><CardContent className="space-y-5"><LanguageButtons current={locale} enabled={props.enabledLocales} onSelect={chooseLanguage} /><p className="text-muted-foreground text-sm">{t("privacy")}</p></CardContent><CardFooter><Button type="button" size="lg" className="min-h-14 w-full text-xl" disabled={busy} onClick={() => void begin()}>{t("startOrder")}</Button></CardFooter></Card> : null}

        {stage === "unavailable" ? <Card className="mx-auto w-full max-w-xl text-center"><CardHeader><CardTitle className="text-2xl">{t("unavailable")}</CardTitle></CardHeader><CardContent><p className="text-muted-foreground">{t("askStaff")}</p></CardContent><CardFooter><Button type="button" size="lg" className="min-h-14 w-full" onClick={() => void heartbeat()}><RefreshCw />{t("checkAgain")}</Button></CardFooter></Card> : null}

        {stage === "catalog" ? <section className="space-y-5"><div className="flex flex-wrap gap-2"><Button type="button" variant={categoryId === null ? "default" : "outline"} size="lg" className="min-h-14" onClick={() => setCategoryId(null)}>{t("allProducts")}</Button>{catalog?.categories.map((category) => <Button key={category.id} type="button" variant={categoryId === category.id ? "default" : "outline"} size="lg" className="min-h-14" onClick={() => setCategoryId(category.id)}>{category.name}</Button>)}</div><div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">{products.map((product) => <button key={product.id} type="button" className="min-h-40 overflow-hidden rounded-xl border bg-card p-0 text-left shadow-sm transition hover:border-primary focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50" disabled={!product.available} onClick={() => openProduct(product.id)}><span className="relative flex aspect-[4/3] items-center justify-center overflow-hidden bg-muted/40">{product.image ? <AppImage src={product.image} alt={product.name} fill sizes="(min-width: 1024px) 20vw, (min-width: 640px) 33vw, 50vw" className={cn("object-cover", !product.available && "grayscale")} /> : <Package className="size-10 text-muted-foreground/35" aria-hidden="true" />}</span><span className="block p-4"><span className="block text-lg font-semibold">{product.name}</span><span className="mt-3 block text-base">{money(product.price, currency, locale)}</span><span className="mt-2 block text-sm text-muted-foreground">{product.available ? "" : t("outOfStock")}</span></span></button>)}</div></section> : null}

        {stage === "product" && selected ? <Card className="mx-auto w-full max-w-2xl"><CardHeader><Button type="button" variant="ghost" className="min-h-14 w-fit" onClick={() => setStage("catalog")}><ChevronLeft />{t("back")}</Button><CardTitle className="text-3xl">{selected.name}</CardTitle><p className="text-xl">{money(selected.price, currency, locale)}</p></CardHeader><CardContent className="space-y-6">{selected.variants.length > 0 ? <fieldset className="space-y-3"><legend className="font-medium">{t("chooseVariant")}</legend><div className="grid gap-2 sm:grid-cols-2">{selected.variants.map((variant) => <Button key={variant.id} type="button" variant={selectedVariantId === variant.id ? "default" : "outline"} className="min-h-14 justify-between" disabled={!variant.available} onClick={() => setSelectedVariantId(variant.id)}>{variant.name}<span>{money(variant.price, currency, locale)}</span></Button>)}</div></fieldset> : null}<Quantity value={productQty} onChange={setProductQty} label={t("quantity")} /></CardContent><CardFooter><Button type="button" size="lg" className="min-h-14 w-full text-lg" disabled={!selected.available || (selected.variants.length > 0 && !selectedVariantId)} onClick={addProduct}>{t("addToCart")}</Button></CardFooter></Card> : null}

        {stage === "cart" ? <Card className="mx-auto w-full max-w-3xl"><CardHeader><div className="flex items-center justify-between"><Button type="button" variant="ghost" className="min-h-14" onClick={() => setStage("catalog")}><ChevronLeft />{t("continueShopping")}</Button><CardTitle className="text-2xl">{t("cart")}</CardTitle></div></CardHeader><CardContent className="space-y-4">{cart.length === 0 ? <p className="text-muted-foreground">{t("emptyCart")}</p> : cart.map((line) => { const product = catalog?.products.find((entry) => entry.id === line.productId); const variant = product?.variants.find((entry) => entry.id === line.variantId); const key = `${line.productId}:${line.variantId ?? ""}`; return <div key={key} className="flex items-center justify-between gap-3 rounded-lg border p-3"><div><p className="font-medium">{product?.name}</p>{variant ? <p className="text-muted-foreground text-sm">{variant.name}</p> : null}</div><Quantity value={line.qty} onChange={(next) => changeCart(key, next - line.qty)} label={t("quantity")} compact /><span className="min-w-24 text-right font-medium">{money((variant?.price ?? product?.price ?? 0) * line.qty, currency, locale)}</span></div>})}<div className="grid gap-2 pt-3 sm:grid-cols-[1fr_auto]"><div className="space-y-2"><Label htmlFor="customer-name">{t("orderName")}</Label><Input id="customer-name" value={customerName} maxLength={40} onChange={(event) => setCustomerName(event.target.value)} placeholder={t("orderNameOptional")} /></div><Button type="button" variant="outline" size="lg" className="min-h-14 self-end" disabled={busy || cart.length === 0} onClick={() => void refreshQuote()}><RefreshCw />{t("refreshPrice")}</Button></div><div className="flex justify-between border-t pt-4 text-xl font-semibold"><span>{t("estimatedTotal")}</span><span>{money(displayedTotal, currency, locale)}</span></div></CardContent><CardFooter><Button type="button" size="lg" className="min-h-14 w-full text-xl" disabled={busy || cart.length === 0} onClick={() => void submit()}>{t("placeOrder")}</Button></CardFooter></Card> : null}

        {stage === "unknown" ? <Card className="mx-auto w-full max-w-xl text-center"><CardHeader><CardTitle className="text-2xl">{t("checkingOrder")}</CardTitle></CardHeader><CardContent><p className="text-muted-foreground">{t("checkingOrderDescription")}</p></CardContent><CardFooter><Button type="button" size="lg" className="min-h-14 w-full" disabled={busy} onClick={() => { const pending = storedPending(); if (pending) void submit(pending); }}><RefreshCw />{t("checkAgain")}</Button></CardFooter></Card> : null}

        {stage === "success" && ticket ? <Button type="button" variant="outline" size="lg" className="mx-auto min-h-14 w-full max-w-xl" onClick={() => setSuccessTimerVersion((version) => version + 1)}>{t("moreTime")}</Button> : null}

        {stage === "success" && ticket ? <Card className="mx-auto w-full max-w-xl text-center"><CardHeader><CardTitle className="text-3xl">{t("orderReceived")}</CardTitle><p className="text-muted-foreground">{t("payAtCounter")}</p></CardHeader><CardContent className="space-y-4"><p className="text-6xl font-bold tracking-wide" aria-live="polite">{ticket.ticket}</p><p>{ticket.businessDate}</p><div className="rounded-lg border p-4 text-left">{ticket.lines.map((line, index) => <div key={`${line.description}:${index}`} className="flex justify-between gap-4"><span>{line.description} × {line.qty}</span><span>{money(line.lineTotal, ticket.currency, locale)}</span></div>)}<div className="mt-3 flex justify-between border-t pt-3 font-semibold"><span>{ticket.labels.estimatedTotal}</span><span>{money(ticket.estimatedTotal, ticket.currency, locale)}</span></div></div><p className="text-sm text-muted-foreground">{ticket.footer}</p></CardContent><CardFooter className="grid w-full gap-3 sm:grid-cols-2"><Button type="button" variant="outline" size="lg" onClick={() => { try { window.print(); } catch { setNotice(t("printFailed")); } }}><Printer />{t("print")}</Button><Button type="button" size="lg" onClick={() => reset()}>{t("done")}</Button></CardFooter></Card> : null}
      </div>
    </main>
  );
}

/** The languages the kiosk offers; `quiet` is the small, neutral chip row the pairing card keeps in its corner. */
function LanguageButtons(props: { current: Locale; enabled: Locale[]; onSelect: (locale: Locale) => void; quiet?: boolean }) {
  if (props.quiet) return <div className="flex flex-wrap justify-end gap-1">{props.enabled.map((code) => <Button key={code} type="button" variant={code === props.current ? "secondary" : "quiet"} size="sm" aria-pressed={code === props.current} onClick={() => props.onSelect(code)}>{localeConfig[code].nativeName}</Button>)}</div>;
  return <div className="flex flex-wrap justify-center gap-2">{props.enabled.map((code) => <Button key={code} type="button" variant={code === props.current ? "default" : "outline"} size="lg" className="min-h-14" onClick={() => props.onSelect(code)}>{localeConfig[code].nativeName}</Button>)}</div>;
}

function Quantity(props: { value: number; onChange: (value: number) => void; label: string; compact?: boolean }) {
  return <div className={cn("flex items-center gap-2", props.compact && "gap-1")} aria-label={props.label}><Button type="button" variant="outline" size={props.compact ? "icon" : "icon-lg"} className="min-h-14 min-w-14" aria-label={`${props.label} -`} onClick={() => props.onChange(Math.max(1, props.value - 1))}><Minus /></Button><output className="min-w-8 text-center font-semibold">{props.value}</output><Button type="button" variant="outline" size={props.compact ? "icon" : "icon-lg"} className="min-h-14 min-w-14" aria-label={`${props.label} +`} onClick={() => props.onChange(Math.min(99, props.value + 1))}><Plus /></Button></div>;
}

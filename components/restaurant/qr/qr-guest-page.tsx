"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Bell } from "@/components/icons/i/bell";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Minus } from "@/components/icons/i/minus";
import { Plus } from "@/components/icons/i/plus";
import { Receipt } from "@/components/icons/i/receipt";
import { ShoppingBag } from "@/components/icons/i/shopping-bag";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { formatCurrency } from "@/lib/intl/money";
import type { QrMenu, QrMenuProduct } from "@/lib/restaurant/qr-menu";
import type { GuestCallKind, QrGuestStage } from "@/lib/restaurant/qr-values";
import { QR_LIMITS } from "@/lib/restaurant/qr-values";
import { cn } from "@/lib/utils";

/**
 * rst-t6 (posmic components/restaurant/qr/qr-guest-page.tsx, cut down, no online bill-pay): a table's QR menu on the
 * guest's phone. The menu by category (an item sold out or out of stock greyed and not tappable), an item's choices
 * (variant, options, a note for the kitchen), the basket and its send, the orders this phone placed and where each
 * stands (read again every 15 s), and the two bells: call a waiter, ask for the bill. Everything is by the code alone.
 */

type Wire<T> = T extends Date ? string : T extends Array<infer U> ? Array<Wire<U>> : T extends object ? { [K in keyof T]: Wire<T[K]> } : T;

export interface GuestInitial {
  valid: true;
  table: { name: string; blocked: boolean };
  branch: { name: string };
  menu: Wire<QrMenu>;
  calls: Array<{ kind: GuestCallKind; status: "open" | "acknowledged"; raisedAt: string }>;
}

interface GuestOrder {
  id: string;
  status: "waiting" | "confirmed" | "rejected";
  stage: QrGuestStage;
  placedAt: string;
  rejectReason: string | null;
  currency: string;
  estimatedTotal: number;
  lines: Array<{ name: string; variantLabel: string | null; qty: number; amount: number; modifiers: string[]; note: string | null }>;
}

interface BasketLine {
  key: string;
  productId: string;
  variantId: string | null;
  name: string;
  qty: number;
  unitPrice: number;
  modifiers: Array<{ optionId: string; name: string }>;
  note: string | null;
}

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(36).slice(2)}`);

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) }, cache: "no-store" });
  const body = (await response.json().catch(() => ({}))) as { success?: boolean; data?: T; message?: string };
  if (!response.ok || body.success === false) throw new Error(body.message || response.statusText);
  return body.data as T;
}

/** The page in place of the menu: a code that opens nothing, or too many reads from one address. */
export function QrGuestUnavailable({ reason }: { reason: "invalid" | "busy" }) {
  const t = useTranslations("restaurant.qr.guest");
  return (
    <div className="mx-auto max-w-md p-4">
      <Card>
        <CardHeader>
          <CardTitle data-testid="qr-guest-unavailable">{reason === "busy" ? t("busyTitle") : t("invalidTitle")}</CardTitle>
          <CardDescription>{reason === "busy" ? t("busyText") : t("invalidText")}</CardDescription>
        </CardHeader>
      </Card>
    </div>
  );
}

export function QrGuestPage({ token, initial }: { token: string; initial: GuestInitial }) {
  const t = useTranslations("restaurant.qr.guest");
  const { menu } = initial;
  const money = useCallback((amount: number) => formatCurrency(amount, menu.currency), [menu.currency]);
  const storeKey = `qr-orders:${token}`;
  const [category, setCategory] = useState<string | null>(null);
  const [picking, setPicking] = useState<Wire<QrMenuProduct> | null>(null);
  const [basket, setBasket] = useState<BasketLine[]>([]);
  const [basketOpen, setBasketOpen] = useState(false);
  const [requestKey, setRequestKey] = useState(newKey);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [orders, setOrders] = useState<GuestOrder[]>([]);
  const [calls, setCalls] = useState<Record<string, boolean>>(() => Object.fromEntries(initial.calls.filter((c) => c.status === "open").map((c) => [c.kind, true])));
  const [calling, setCalling] = useState<GuestCallKind | null>(null);

  const shown = useMemo(() => menu.products.filter((product) => !category || product.categoryId === category), [menu.products, category]);
  const count = basket.reduce((sum, line) => sum + line.qty, 0);
  const total = basket.reduce((sum, line) => sum + line.qty * line.unitPrice, 0);

  const readOrders = useCallback(async () => {
    let ids: string[] = [];
    try {
      ids = JSON.parse(window.localStorage.getItem(storeKey) ?? "[]") as string[];
    } catch {
      ids = [];
    }
    if (ids.length === 0) return;
    try {
      const answer = await call<{ valid: boolean; orders?: GuestOrder[] }>(`/api/restaurant/qr/menu/${token}/orders?ids=${ids.slice(-QR_LIMITS.ordersPerRead).join(",")}`);
      if (answer.valid && answer.orders) setOrders(answer.orders);
    } catch {
      // A read that fails is tried again on the next tick.
    }
  }, [storeKey, token]);

  useEffect(() => {
    void readOrders();
    const timer = window.setInterval(() => void readOrders(), 15_000);
    return () => window.clearInterval(timer);
  }, [readOrders]);

  const add = (line: Omit<BasketLine, "key">) => {
    setBasket((lines) => {
      const same = lines.find((existing) => existing.productId === line.productId && existing.variantId === line.variantId && existing.note === line.note && JSON.stringify(existing.modifiers) === JSON.stringify(line.modifiers));
      if (same) return lines.map((existing) => (existing === same ? { ...existing, qty: Math.min(QR_LIMITS.qtyPerLine, existing.qty + line.qty) } : existing));
      return [...lines, { ...line, key: newKey() }];
    });
    setRequestKey(newKey());
  };

  const changeQty = (key: string, delta: number) => {
    setBasket((lines) => lines.flatMap((line) => (line.key !== key ? [line] : line.qty + delta <= 0 ? [] : [{ ...line, qty: Math.min(QR_LIMITS.qtyPerLine, line.qty + delta) }])));
    setRequestKey(newKey());
  };

  const send = async () => {
    setSending(true);
    setError(null);
    try {
      const order = await call<GuestOrder>(`/api/restaurant/qr/menu/${token}/orders`, {
        method: "POST",
        body: JSON.stringify({
          clientRequestId: requestKey,
          lines: basket.map((line) => ({ productId: line.productId, variantId: line.variantId, qty: line.qty, modifiers: line.modifiers.map((m) => ({ optionId: m.optionId })), note: line.note })),
        }),
      });
      let ids: string[] = [];
      try {
        ids = JSON.parse(window.localStorage.getItem(storeKey) ?? "[]") as string[];
      } catch {
        ids = [];
      }
      window.localStorage.setItem(storeKey, JSON.stringify([...ids.filter((id) => id !== order.id), order.id].slice(-QR_LIMITS.ordersPerRead)));
      setOrders((list) => [...list.filter((o) => o.id !== order.id), order]);
      setBasket([]);
      setBasketOpen(false);
      setRequestKey(newKey());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("sendFailed"));
    } finally {
      setSending(false);
    }
  };

  const ring = async (kind: GuestCallKind) => {
    setCalling(kind);
    setError(null);
    try {
      await call(`/api/restaurant/qr/menu/${token}/calls`, { method: "POST", body: JSON.stringify({ kind }) });
      setCalls((open) => ({ ...open, [kind]: true }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("sendFailed"));
    } finally {
      setCalling(null);
    }
  };

  return (
    <div className="mx-auto flex max-w-xl flex-col gap-4 p-4 pb-28" data-qr-guest="">
      <header className="space-y-1">
        <p className="text-sm text-muted-foreground">{initial.branch.name}</p>
        <h1 className="text-2xl font-semibold">{t("tableTitle", { table: initial.table.name })}</h1>
        <p className="text-sm text-muted-foreground">{menu.intake === "confirm" ? t("intakeConfirm") : t("intakeKitchen")}</p>
      </header>

      {initial.table.blocked ? (
        <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">
          {t("blocked")}
        </p>
      ) : null}

      <div className="grid grid-cols-2 gap-2">
        <Button variant="outline" disabled={calling !== null} onClick={() => void ring("waiter")} data-qr-call="waiter">
          {calling === "waiter" ? <Loader2 className="size-4 animate-spin" /> : <Bell className="size-4" />}
          {calls.waiter ? t("waiterComing") : t("callWaiter")}
        </Button>
        <Button variant="outline" disabled={calling !== null} onClick={() => void ring("bill")} data-qr-call="bill">
          {calling === "bill" ? <Loader2 className="size-4 animate-spin" /> : <Receipt className="size-4" />}
          {calls.bill ? t("billComing") : t("askBill")}
        </Button>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {orders.length > 0 ? (
        <section className="space-y-2" data-qr-orders="">
          <h2 className="text-lg font-medium">{t("yourOrders")}</h2>
          {orders.map((order) => (
            <Card key={order.id} className="gap-2 p-3">
              <div className="flex items-center justify-between gap-2">
                <Badge variant={order.stage === "rejected" || order.stage === "lapsed" ? "destructive" : "secondary"}>{t(`stages.${order.stage}`)}</Badge>
                <span className="text-sm font-medium">{money(order.estimatedTotal)}</span>
              </div>
              <ul className="text-sm text-muted-foreground">
                {order.lines.map((line, index) => (
                  <li key={index}>
                    {line.qty} × {line.name}
                    {line.variantLabel ? ` (${line.variantLabel})` : ""}
                    {line.modifiers.length ? ` · ${line.modifiers.join(", ")}` : ""}
                  </li>
                ))}
              </ul>
              {order.rejectReason ? <p className="text-sm text-destructive">{t("rejectedBecause", { reason: order.rejectReason })}</p> : null}
            </Card>
          ))}
        </section>
      ) : null}

      {menu.categories.length > 1 ? (
        <nav className="-mx-4 flex gap-2 overflow-x-auto px-4" aria-label={t("categories")}>
          <Button size="sm" variant={category === null ? "default" : "outline"} onClick={() => setCategory(null)}>
            {t("all")}
          </Button>
          {menu.categories.map((entry) => (
            <Button key={entry.id} size="sm" variant={category === entry.id ? "default" : "outline"} onClick={() => setCategory(entry.id)}>
              {entry.name}
            </Button>
          ))}
        </nav>
      ) : null}

      <ul className="grid gap-2" data-qr-menu="">
        {shown.map((product) => (
          <li key={product.id}>
            <button
              type="button"
              disabled={!product.available || initial.table.blocked}
              onClick={() => setPicking(product)}
              className={cn("flex w-full items-center gap-3 rounded-lg border bg-card p-3 text-left", !product.available && "cursor-not-allowed opacity-50 grayscale")}
              data-qr-item={product.id}
              data-unavailable={product.unavailable ?? undefined}
            >
              {product.image ? <img src={product.image} alt="" className="size-16 shrink-0 rounded-md object-cover" /> : null}
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{product.name}</span>
                {product.description ? <span className="line-clamp-2 block text-sm text-muted-foreground">{product.description}</span> : null}
                {product.unavailable ? <span className="block text-sm text-destructive">{t(`unavailable.${product.unavailable}`)}</span> : null}
              </span>
              <span className="shrink-0 text-sm font-medium">{product.variants.length > 0 ? t("from", { price: money(product.price) }) : money(product.price)}</span>
            </button>
          </li>
        ))}
      </ul>
      {!menu.pricesIncludeTax ? <p className="text-xs text-muted-foreground">{t("taxAdded")}</p> : null}

      {count > 0 ? (
        <div className="fixed inset-x-0 bottom-0 border-t bg-background p-3">
          <Button className="mx-auto flex w-full max-w-xl" size="lg" onClick={() => setBasketOpen(true)} data-qr-basket="">
            <ShoppingBag className="size-4" />
            {t("viewBasket", { count })} · {money(total)}
          </Button>
        </div>
      ) : null}

      {picking ? <ItemDialog product={picking} money={money} onClose={() => setPicking(null)} onAdd={(line) => { add(line); setPicking(null); }} /> : null}

      <Sheet open={basketOpen} onOpenChange={setBasketOpen}>
        <SheetContent side="bottom" className="max-h-[85svh] overflow-y-auto">
          <SheetHeader>
            <SheetTitle>{t("basket")}</SheetTitle>
          </SheetHeader>
          <ul className="space-y-3 px-4">
            {basket.map((line) => (
              <li key={line.key} className="flex items-center gap-3">
                <span className="min-w-0 flex-1 text-sm">
                  <span className="block font-medium">{line.name}</span>
                  {line.modifiers.length ? <span className="block text-muted-foreground">{line.modifiers.map((m) => m.name).join(", ")}</span> : null}
                  {line.note ? <span className="block text-muted-foreground">“{line.note}”</span> : null}
                </span>
                <Button size="icon" variant="outline" aria-label={t("less")} onClick={() => changeQty(line.key, -1)}>
                  <Minus className="size-4" />
                </Button>
                <span className="w-6 text-center tabular-nums">{line.qty}</span>
                <Button size="icon" variant="outline" aria-label={t("more")} onClick={() => changeQty(line.key, 1)}>
                  <Plus className="size-4" />
                </Button>
                <span className="w-20 text-right text-sm">{money(line.qty * line.unitPrice)}</span>
              </li>
            ))}
          </ul>
          <SheetFooter>
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            <Button size="lg" disabled={sending || basket.length === 0 || initial.table.blocked} onClick={() => void send()} data-qr-send="">
              {sending ? <Loader2 className="size-4 animate-spin" /> : null}
              {t("send", { total: money(total) })}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function ItemDialog({ product, money, onClose, onAdd }: { product: Wire<QrMenuProduct>; money: (amount: number) => string; onClose: () => void; onAdd: (line: Omit<BasketLine, "key">) => void }) {
  const t = useTranslations("restaurant.qr.guest");
  const firstVariant = product.variants.find((variant) => variant.available) ?? null;
  const [variantId, setVariantId] = useState<string | null>(firstVariant?.id ?? null);
  const [chosen, setChosen] = useState<string[]>(() => product.modifierGroups.flatMap((group) => group.options.filter((option) => option.isDefault).map((option) => option.id)));
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState("");
  const variant = product.variants.find((candidate) => candidate.id === variantId) ?? null;
  const options = product.modifierGroups.flatMap((group) => group.options.map((option) => ({ ...option, groupId: group.id })));
  const unit = (variant ? variant.price : product.price) + options.filter((option) => chosen.includes(option.id)).reduce((sum, option) => sum + option.priceDelta, 0);
  const missing = product.modifierGroups.find((group) => group.options.filter((option) => chosen.includes(option.id)).length < group.minSelect);

  const toggle = (groupId: string, optionId: string) => {
    const group = product.modifierGroups.find((entry) => entry.id === groupId)!;
    const inGroup = group.options.map((option) => option.id);
    setChosen((current) => {
      if (current.includes(optionId)) return current.filter((id) => id !== optionId);
      const picked = current.filter((id) => inGroup.includes(id));
      if (group.maxSelect === 1) return [...current.filter((id) => !inGroup.includes(id)), optionId];
      if (group.maxSelect !== null && picked.length >= group.maxSelect) return current;
      return [...current, optionId];
    });
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="max-h-[90svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{product.name}</DialogTitle>
        </DialogHeader>
        {product.description ? <p className="text-sm text-muted-foreground">{product.description}</p> : null}
        {product.variants.length > 0 ? (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t("chooseOne")}</legend>
            {product.variants.map((entry) => (
              <label key={entry.id} className={cn("flex items-center gap-2 text-sm", !entry.available && "opacity-50")}>
                <input type="radio" name="variant" disabled={!entry.available} checked={variantId === entry.id} onChange={() => setVariantId(entry.id)} />
                <span className="flex-1">{entry.name}</span>
                <span>{entry.available ? money(entry.price) : t(`unavailable.${entry.unavailable ?? "out_of_stock"}`)}</span>
              </label>
            ))}
          </fieldset>
        ) : null}
        {product.modifierGroups.map((group) => (
          <fieldset key={group.id} className="space-y-2">
            <legend className="text-sm font-medium">
              {group.name}
              {group.minSelect > 0 ? <span className="ml-1 text-xs text-muted-foreground">({t("required")})</span> : null}
            </legend>
            {group.options.map((option) => (
              <label key={option.id} className="flex items-center gap-2 text-sm">
                <input type={group.maxSelect === 1 ? "radio" : "checkbox"} name={group.id} checked={chosen.includes(option.id)} onChange={() => toggle(group.id, option.id)} />
                <span className="flex-1">{option.name}</span>
                {option.priceDelta ? <span>{option.priceDelta > 0 ? "+" : ""}{money(option.priceDelta)}</span> : null}
              </label>
            ))}
          </fieldset>
        ))}
        <Textarea placeholder={t("notePlaceholder")} maxLength={QR_LIMITS.lineNote} value={note} onChange={(event) => setNote(event.target.value)} />
        <div className="flex items-center justify-center gap-3">
          <Button size="icon" variant="outline" aria-label={t("less")} disabled={qty <= 1} onClick={() => setQty((n) => n - 1)}>
            <Minus className="size-4" />
          </Button>
          <span className="w-8 text-center text-lg tabular-nums">{qty}</span>
          <Button size="icon" variant="outline" aria-label={t("more")} disabled={qty >= QR_LIMITS.qtyPerLine} onClick={() => setQty((n) => n + 1)}>
            <Plus className="size-4" />
          </Button>
        </div>
        <DialogFooter>
          <Button
            className="w-full"
            disabled={Boolean(missing) || (product.variants.length > 0 && !variant)}
            onClick={() =>
              onAdd({
                productId: product.id,
                variantId: variant?.id ?? null,
                name: variant ? `${product.name} (${variant.name})` : product.name,
                qty,
                unitPrice: unit,
                modifiers: options.filter((option) => chosen.includes(option.id)).map((option) => ({ optionId: option.id, name: option.name })),
                note: note.trim() || null,
              })
            }
          >
            {missing ? t("chooseFrom", { group: missing.name }) : t("add", { price: money(unit * qty) })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

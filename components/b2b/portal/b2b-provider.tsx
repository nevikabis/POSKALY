"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { CircleUser } from "@/components/icons/i/circle-user";
import { List } from "@/components/icons/i/list";
import { LogOut } from "@/components/icons/i/log-out";
import { Repeat } from "@/components/icons/i/repeat";
import Link from "@/components/language/link";
import { CartButton, CartDrawer } from "@/components/patterns/cart-drawer";
import { PublicPage, PublicStateCard } from "@/components/patterns/public-page";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { b2b, money, newRequestKey, PUBLIC, refusalCode } from "../b2b-api";
import { useB2bText } from "../b2b-text";
import { B2bAccountChoice, B2bSignIn } from "./b2b-sign-in";
import type { Account, CartWire, SessionState } from "./b2b-wire";

interface B2bContext {
  handle: string;
  storeName: string;
  me: Extract<SessionState, { status: "in" }>["current"];
  accounts: Account[];
  cart: CartWire | null;
  refreshCart: () => Promise<void>;
  addItems: (lines: Array<{ productId: string; variantId?: string | null; qty: number }>) => Promise<boolean>;
  openCart: () => void;
  signOut: () => Promise<void>;
  switchAccount: () => void;
  /** The role may order (a viewer sees prices only). */
  canOrder: boolean;
}

const Context = createContext<B2bContext | null>(null);

export function useB2b(): B2bContext {
  const value = useContext(Context);
  if (!value) throw new Error("useB2b is used inside B2bProvider");
  return value;
}

const TABS = [
  { href: "/b2b", key: "home", label: "Home", exact: true },
  { href: "/b2b/catalogue", key: "catalogue", label: "Catalogue" },
  { href: "/b2b/quick-order", key: "quickOrder", label: "Quick order", order: true },
  { href: "/b2b/orders", key: "orders", label: "Orders" },
  { href: "/b2b/quotes", key: "quotes", label: "Quotes" },
  { href: "/b2b/approvals", key: "approvals", label: "Approvals", approver: true },
  { href: "/b2b/statement", key: "statement", label: "Statement" },
] as const;

/**
 * CG3 W3-T10 (COM-B3, COM-B6): the B2B portal's session and cart for every page under `/{handle}/b2b`. Signed out: the
 * sign-in; signed in with two or more companies and none chosen: "Choose an account"; otherwise the page, with the
 * cart drawer (K9) one press away from every page. The session is the business's http-only cookie; this reads it
 * only through `GET /api/v1/public/b2b/session`.
 */
export function B2bProvider({ handle, storeName, children }: { handle: string; storeName: string; children: ReactNode }) {
  const bt = useB2bText();
  const [session, setSession] = useState<SessionState>({ status: "loading" });
  const [cart, setCart] = useState<CartWire | null>(null);
  const [cartOpen, setCartOpen] = useState(false);

  const loadSession = useCallback(async () => {
    try {
      const answer = await b2b<{ signedIn: false } | { signedIn: true; current: Extract<SessionState, { status: "in" }>["current"] | null; accounts: Account[] }>(`${PUBLIC}/session`);
      if (!answer.signedIn) setSession({ status: "out" });
      else if (answer.current) setSession({ status: "in", current: answer.current, accounts: answer.accounts });
      else setSession({ status: "choosing", accounts: answer.accounts });
    } catch {
      setSession({ status: "out" });
    }
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  const refreshCart = useCallback(async () => {
    try {
      setCart(await b2b<CartWire>(`${PUBLIC}/cart`));
    } catch {
      setCart(null);
    }
  }, []);

  useEffect(() => {
    if (session.status === "in") void refreshCart();
    else setCart(null);
  }, [session.status, refreshCart]);

  const signOut = useCallback(async () => {
    try {
      await b2b(`${PUBLIC}/session/sign-out`, { method: "POST", body: {} });
    } finally {
      setSession({ status: "out" });
    }
  }, []);

  const addItems = useCallback(
    async (lines: Array<{ productId: string; variantId?: string | null; qty: number }>) => {
      try {
        setCart(await b2b<CartWire>(`${PUBLIC}/cart/items`, { method: "POST", body: { lines } }));
        return true;
      } catch (error) {
        toast.error(refusalCode(error) === "B2B_ROLE_REFUSED" ? bt("cart.viewerRefused", "Your access is for viewing only. Ask an approver for ordering access.") : describeApiError(error, bt("cart.addFailed", "That was not added to your cart.")));
        return false;
      }
    },
    [bt],
  );

  const value = useMemo<B2bContext | null>(() => {
    if (session.status !== "in") return null;
    return {
      handle,
      storeName,
      me: session.current,
      accounts: session.accounts,
      cart,
      refreshCart,
      addItems,
      openCart: () => setCartOpen(true),
      signOut,
      switchAccount: () => setSession({ status: "choosing", accounts: session.accounts }),
      canOrder: session.current.role !== "viewer",
    };
  }, [session, handle, storeName, cart, refreshCart, addItems, signOut]);

  if (session.status === "loading") {
    return (
      <PublicPage shop={{ name: storeName }} width="regular">
        <div className="flex flex-col gap-4" aria-busy="true">
          <Skeleton className="h-10 w-2/3" />
          <Skeleton className="h-40 w-full" />
        </div>
      </PublicPage>
    );
  }
  if (session.status === "out") {
    return (
      <PublicPage shop={{ name: storeName }} width="narrow" title={bt("signIn.pageTitle", "Order online")}>
        <B2bSignIn storeName={storeName} onSignedIn={() => void loadSession()} />
      </PublicPage>
    );
  }
  if (session.status === "choosing") {
    return (
      <PublicPage shop={{ name: storeName }} width="narrow" title={bt("home.chooseAccount", "Choose an account")}>
        <B2bAccountChoice accounts={session.accounts} onChosen={() => void loadSession()} signOut={() => void signOut()} />
      </PublicPage>
    );
  }
  if (!value) return null;
  return (
    <Context.Provider value={value}>
      {children}
      <B2bCartDrawer open={cartOpen} onOpenChange={setCartOpen} />
    </Context.Provider>
  );
}

/** The frame of one page: the shop's header with the portal tabs, the cart and the account menu. */
export function B2bPage({ width = "wide", title, children }: { width?: "narrow" | "regular" | "wide"; title: string; children: ReactNode }) {
  const bt = useB2bText();
  const b = useB2b();
  const pathname = usePathname();
  const tabs = TABS.filter((tab) => !("approver" in tab && tab.approver) || b.me.role === "approver").filter((tab) => !("order" in tab && tab.order) || b.canOrder);
  const active = (tab: (typeof TABS)[number]) => ("exact" in tab && tab.exact ? new RegExp(`/b2b/?$`).test(pathname) : pathname.includes(tab.href));
  const waiting = 0;
  return (
    <PublicPage
      shop={{ name: b.storeName, homeHref: "/b2b" }}
      width={width}
      title={title}
      headerEnd={
        <div className="flex items-center gap-1">
          <nav aria-label={bt("nav.label", "Ordering pages")} className="hidden items-center gap-1 lg:flex">
            {tabs.map((tab) => (
              <Link key={tab.key} href={tab.href} aria-current={active(tab) ? "page" : undefined} className={`rounded-full px-3 py-1.5 text-small font-medium ${active(tab) ? "bg-action-soft text-action-ink" : "text-ink-2 hover:bg-muted hover:text-ink"}`}>
                {bt(`nav.${tab.key}`, tab.label)}
                {tab.key === "approvals" && waiting > 0 ? <span className="ms-1 text-status-warning-ink">{waiting}</span> : null}
              </Link>
            ))}
          </nav>
          {/* A phone has no room for the tabs: one visible Menu button lists them (from 1024 the tabs are in the header). */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="lg:hidden" data-b2b-menu="">
                <List aria-hidden className="size-4" />
                {bt("nav.menu", "Menu")}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-48">
              <DropdownMenuLabel>{bt("nav.label", "Ordering pages")}</DropdownMenuLabel>
              {tabs.map((tab) => (
                <DropdownMenuItem key={tab.key} asChild>
                  <Link href={tab.href} aria-current={active(tab) ? "page" : undefined} className={active(tab) ? "font-semibold text-action-ink" : undefined}>
                    {bt(`nav.${tab.key}`, tab.label)}
                  </Link>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          {b.canOrder ? <CartButton count={b.cart?.count ?? 0} onClick={b.openCart} label={bt("cart.title", "Cart")} /> : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton label={bt("nav.account", "Account")}>
                <CircleUser aria-hidden />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-56">
              <DropdownMenuLabel>
                <span className="block">{b.me.contactName}</span>
                <span className="block text-caption font-normal text-ink-3">{b.me.companyName}</span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              {b.accounts.length > 1 ? (
                <DropdownMenuItem onSelect={b.switchAccount}>
                  <Repeat aria-hidden className="size-4" />
                  {bt("home.switchAccount", "Switch account")}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem onSelect={() => void b.signOut()}>
                <LogOut aria-hidden className="size-4" />
                {bt("home.signOut", "Sign out")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      }
    >
      {children}
    </PublicPage>
  );
}

type Placed = { kind: "order"; number: string; confirmed: boolean } | { kind: "approval"; number: string; approvers: string[] } | { kind: "quote"; number: string };

function B2bCartDrawer({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const bt = useB2bText();
  const router = useRouter();
  const b = useB2b();
  const cart = b.cart;
  const [busy, setBusy] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [done, setDone] = useState<Placed | null>(null);
  const [requestKey, setRequestKey] = useState(() => newRequestKey());
  const [fields, setFields] = useState({ po: "", note: "" });

  useEffect(() => {
    if (cart) setFields({ po: cart.customerPo ?? "", note: cart.note ?? "" });
  }, [cart?.customerPo, cart?.note]); // eslint-disable-line react-hooks/exhaustive-deps

  const currency = cart?.currency;
  const fmt = (value: number) => money(value, currency);
  const address = cart?.addresses.find((item) => item.id === cart.deliveryAddressId);

  const changeLines = async (productId: string, qty: number, variantId: string | null) => {
    if (!cart) return;
    setUpdating(true);
    setProblem(undefined);
    try {
      const lines = cart.lines.map((line) => ({ productId: line.productId, variantId: line.variantId, qty: line.productId === productId && line.variantId === variantId ? qty : line.qty }));
      await b2b<CartWire>(`${PUBLIC}/cart`, { method: "PUT", body: { lines } });
      await b.refreshCart();
    } catch (error) {
      setProblem(describeApiError(error, bt("cart.updateFailed", "The cart did not change.")));
    } finally {
      setUpdating(false);
    }
  };

  const saveDetails = async (next: { po?: string; note?: string; requestedOn?: string | null; addressId?: string | null }) => {
    try {
      await b2b<CartWire>(`${PUBLIC}/cart/details`, { method: "PUT", body: { customerPo: next.po ?? fields.po, note: next.note ?? fields.note, requestedOn: next.requestedOn === undefined ? (cart?.requestedOn ?? null) : next.requestedOn, deliveryAddressId: next.addressId === undefined ? (cart?.deliveryAddressId ?? null) : next.addressId } });
      await b.refreshCart();
    } catch (error) {
      setProblem(describeApiError(error, bt("cart.updateFailed", "The cart did not change.")));
    }
  };

  const place = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      await saveDetails({});
      const answer = await b2b<{ kind: "order"; number: string; confirmed: boolean } | { kind: "approval"; number: string; approvers: string[] }>(`${PUBLIC}/orders`, { method: "POST", body: { requestKey } });
      setDone(answer);
      setRequestKey(newRequestKey());
      await b.refreshCart();
    } catch (error) {
      setProblem(refusalCode(error) === "B2B_ROLE_REFUSED" ? bt("cart.viewerRefused", "Your access is for viewing only. Ask an approver for ordering access.") : describeApiError(error, bt("cart.placeFailed", "The order was not placed. Your cart is kept.")));
    } finally {
      setBusy(false);
    }
  };

  const askQuote = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const answer = await b2b<{ number: string }>(`${PUBLIC}/quote-requests`, { method: "POST", body: { requestKey: newRequestKey() } });
      setDetailsOpen(false);
      setDone({ kind: "quote", number: answer.number });
      await b.refreshCart();
    } catch (error) {
      setProblem(describeApiError(error, bt("cart.placeFailed", "The order was not placed. Your cart is kept.")));
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    const title = done.kind === "order" ? bt("cart.placed", "Order {number} placed", { number: done.number }) : done.kind === "approval" ? bt("cart.sentForApproval", "Sent to {name} for approval", { name: done.approvers.join(", ") || bt("cart.anApprover", "an approver") }) : bt("cart.quoteSent", "Quote request {number} sent", { number: done.number });
    const body = done.kind === "order" && !done.confirmed ? bt("cart.waitingConfirm", "It waits for {shop} to confirm: your account is over its credit limit.", { shop: b.storeName }) : undefined;
    return (
      <Dialog open={open} onOpenChange={(next) => { onOpenChange(next); if (!next) setDone(null); }}>
        <DialogContent className="max-w-[560px] p-0">
          <DialogHeader className="sr-only">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{title}</DialogDescription>
          </DialogHeader>
          <PublicStateCard
            kind="done"
            title={title}
            body={body}
            actions={
              <Button
                onClick={() => {
                  setDone(null);
                  onOpenChange(false);
                  router.push(done.kind === "order" || done.kind === "approval" ? (done.kind === "order" ? "/b2b/orders" : "/b2b/orders") : "/b2b/quotes");
                }}
              >
                {done.kind === "quote" ? bt("cart.viewQuotes", "View quotes") : bt("cart.viewOrder", "View order")}
              </Button>
            }
          />
        </DialogContent>
      </Dialog>
    );
  }

  const approval = cart?.approval;
  const approvalLine = approval?.needed ? bt("cart.approvalRule", "Orders over {amount} need approval from {names}.", { amount: fmt(approval!.limit ?? 0), names: approval!.approvers.join(` ${bt("cart.or", "or")} `) || bt("cart.anApprover", "an approver") }) : null;

  return (
    <>
      <CartDrawer
        open={open}
        onOpenChange={onOpenChange}
        state={cart ? "ready" : "loading"}
        lines={(cart?.lines ?? []).map((line) => ({
          id: `${line.productId}:${line.variantId ?? ""}`,
          name: line.name,
          meta: line.sku ?? undefined,
          imageUrl: line.imageUrl ?? undefined,
          unitPrice: fmt(line.unitPrice),
          quantity: line.qty,
          lineTotal: fmt(line.lineTotal),
          note: line.stock.tracked && line.stock.backordered > 0 ? { kind: "stock" as const, text: bt("cart.backordered", "Only {n} in stock · {m} back-ordered", { n: line.stock.available, m: line.stock.backordered }) } : undefined,
        }))}
        totals={{ subtotal: fmt(cart?.subtotal ?? 0), discount: cart && cart.discountTotal > 0 ? `−${fmt(cart.discountTotal)}` : undefined, tax: cart && cart.taxTotal > 0 ? fmt(cart.taxTotal) : undefined, total: fmt(cart?.total ?? 0) }}
        credit={cart && cart.credit.limit > 0 ? { available: fmt(cart.credit.available), overBy: cart.credit.overBy > 0 ? fmt(cart.credit.overBy) : undefined } : undefined}
        context={{ text: `${bt("cart.orderingFor", "Ordering for {company}", { company: b.me.companyName })}${address ? ` · ${address.label}` : ""}${approval?.needed && approvalLine ? ` · ${approvalLine}` : ""}`, onChange: () => setDetailsOpen(true) }}
        fields={{ po: fields.po, note: fields.note, onChange: (next) => { setFields(next); } }}
        primary={{ label: approval?.needed ? bt("cart.sendForApproval", "Send for approval") : bt("cart.placeOrder", "Place order"), onClick: () => void place(), disabledReason: busy ? undefined : undefined }}
        onQuantity={(id, quantity) => {
          const [productId, variantId] = id.split(":");
          void changeLines(productId!, quantity, variantId ? variantId : null);
        }}
        onRemove={(id) => {
          const [productId, variantId] = id.split(":");
          void changeLines(productId!, 0, variantId ? variantId : null);
        }}
        onKeepShopping={() => { onOpenChange(false); router.push("/b2b/catalogue"); }}
        updating={updating || busy}
        error={problem}
        empty={
          <div className="flex flex-col items-center gap-3">
            <p className="text-small text-ink-3">{bt("cart.empty", "Your cart is empty.")}</p>
            <Button variant="secondary" onClick={() => { onOpenChange(false); router.push("/b2b/catalogue"); }}>{bt("cart.browse", "Browse the catalogue")}</Button>
          </div>
        }
      />
      <Dialog open={detailsOpen} onOpenChange={setDetailsOpen}>
        <DialogContent className="max-w-[520px]">
          <DialogHeader>
            <DialogTitle>{bt("cart.delivery", "Delivery")}</DialogTitle>
            <DialogDescription>{bt("cart.deliveryHint", "Where and when you want the goods.")}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4">
            {cart && cart.addresses.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="b2b-cart-address">{bt("cart.address", "Delivery address")}</Label>
                <NativeSelect id="b2b-cart-address" value={cart.deliveryAddressId ?? ""} onChange={(event) => void saveDetails({ addressId: event.target.value || null })}>
                  <option value="">{bt("cart.pickup", "No address: I collect")}</option>
                  {cart.addresses.map((item) => (
                    <option key={item.id} value={item.id}>{item.label}</option>
                  ))}
                </NativeSelect>
              </div>
            ) : null}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="b2b-cart-date">{bt("cart.requestedOn", "Requested delivery date")}</Label>
              <Input id="b2b-cart-date" type="date" value={cart?.requestedOn ?? ""} onChange={(event) => void saveDetails({ requestedOn: event.target.value || null })} />
            </div>
            {cart && cart.lines.length > 0 ? (
              <Button variant="quiet" className="self-start" disabled={busy} onClick={() => void askQuote()}>{bt("cart.askQuote", "Ask for a quote instead")}</Button>
            ) : null}
          </div>
          <DialogFooter>
            <Button onClick={() => { setDetailsOpen(false); void saveDetails({ po: fields.po, note: fields.note }); }}>{bt("common.done", "Done")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

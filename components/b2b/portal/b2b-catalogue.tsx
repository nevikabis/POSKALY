"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import { PackageSearch } from "@/components/icons/i/package-search";
import { Search } from "@/components/icons/i/search";
import { StorefrontGrid, type StorefrontItem } from "@/components/patterns/storefront-grid";
import { QuantityStepper } from "@/components/patterns/quantity-stepper";
import { EmptyState } from "@/components/common/empty-state";
import { Button, PlainButton } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { describeApiError } from "@/lib/api/client";
import { b2b, money, PUBLIC, query } from "../b2b-api";
import { useB2bText } from "../b2b-text";
import { B2bPage, useB2b } from "./b2b-provider";
import type { CatalogueItemWire } from "./b2b-wire";

interface Page {
  items: CatalogueItemWire[];
  nextCursor: string | null;
  categories: Array<{ id: string; name: string }>;
}

interface Tiers {
  price: number;
  currency: string;
  tiers: Array<{ minQty: number; price: number }>;
}

/**
 * CG3 W3-T10 (COM-B4): the catalogue at the company's own prices: K8 `StorefrontGrid`, list view by default, "Your price"
 * with the list price struck, the tier hint, the stock dot and a stepper. A viewer sees prices only (`canOrder` false:
 * the grid's own banner). A product opens a sheet (`?product=<id>`) with the price at each quantity.
 */
export function B2bCatalogue() {
  const bt = useB2bText();
  const b = useB2b();
  const router = useRouter();
  // The app's spelling of this page, which the locale router takes back to the address bar's (the query dropped).
  const pathname = usePathname();
  const params = useSearchParams();
  const [view, setView] = useState<"grid" | "list">("list");
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [orderedBefore, setOrderedBefore] = useState(false);
  const [items, setItems] = useState<CatalogueItemWire[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [categories, setCategories] = useState<Array<{ id: string; name: string }>>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [more, setMore] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const load = useCallback(
    async (after: string | null) => {
      try {
        const page = await b2b<Page>(`${PUBLIC}/catalogue${query({ search: term, categoryId, orderedBefore: orderedBefore ? "true" : undefined, after })}`);
        setItems((current) => (after ? [...current, ...page.items] : page.items));
        setCursor(page.nextCursor);
        setCategories(page.categories);
        setState("ready");
      } catch {
        setState("error");
      } finally {
        setMore(false);
      }
    },
    [term, categoryId, orderedBefore],
  );

  useEffect(() => {
    setState("loading");
    void load(null);
  }, [load]);

  const fmt = useCallback((value: number, currency: string) => money(value, currency), []);
  const grid: StorefrontItem[] = useMemo(
    () =>
      items.map((item) => ({
        id: item.id,
        href: `?product=${item.id}`,
        name: item.name,
        meta: item.sku ?? undefined,
        imageUrl: item.imageUrl ?? undefined,
        category: item.category ?? undefined,
        price: fmt(item.price, item.currency),
        listPrice: item.listPrice !== null ? fmt(item.listPrice, item.currency) : undefined,
        tierHint: item.tier ? bt("catalogue.tierHint", "From {price} at {qty}+", { price: fmt(item.tier.price, item.currency), qty: item.tier.minQty }) : undefined,
        stock: item.stock,
        stockCount: item.stockCount ?? undefined,
      })),
    [items, fmt, bt],
  );
  const inCart = useMemo(() => Object.fromEntries((b.cart?.lines ?? []).map((line) => [line.productId, line.qty])), [b.cart]);
  const productId = params.get("product");

  return (
    <B2bPage title={bt("nav.catalogue", "Catalogue")}>
      <div className="flex flex-col gap-4" data-testid="b2b-catalogue">
        <div className="flex flex-col gap-1">
          <h1 className="text-title-1">{bt("nav.catalogue", "Catalogue")}</h1>
          {/* E-C-9: said once here, not as "Your price" under every product. */}
          <p className="text-small text-ink-2">{bt("catalogue.pricesAreYours", "Prices shown are the prices agreed with your company.")}</p>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label={bt("catalogue.filters", "Filters")}>
          <Chip active={categoryId === null && !orderedBefore} onClick={() => { setCategoryId(null); setOrderedBefore(false); }}>{bt("catalogue.all", "All")}</Chip>
          <Chip active={orderedBefore} onClick={() => setOrderedBefore((value) => !value)}>{bt("catalogue.orderedBefore", "Ordered before")}</Chip>
          {categories.slice(0, 12).map((category) => (
            <Chip key={category.id} active={categoryId === category.id} onClick={() => setCategoryId((current) => (current === category.id ? null : category.id))}>
              {category.name}
            </Chip>
          ))}
        </div>
        <StorefrontGrid
          items={grid}
          view={view}
          onViewChange={setView}
          state={state === "loading" ? "loading" : state === "error" ? "error" : "ready"}
          onRetry={() => void load(null)}
          canOrder={b.canOrder}
          askAdmin={b.cart?.approval.approvers[0] ?? bt("catalogue.anApprover", "an approver")}
          inCart={inCart}
          onAdd={async (item, quantity) => {
            await b.addItems([{ productId: item.id, qty: quantity }]);
          }}
          toolbar={
            <div className="relative w-full max-w-sm">
              <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
              <Input aria-label={bt("catalogue.search", "Search products")} className="ps-9" placeholder={bt("catalogue.search", "Search products")} value={search} onChange={(event) => setSearch(event.target.value)} />
            </div>
          }
          empty={<EmptyState kind={term || categoryId || orderedBefore ? "filtered" : "empty"} icon={<PackageSearch aria-hidden />} title={term || categoryId || orderedBefore ? bt("catalogue.noneFound", "Nothing found") : bt("catalogue.none", "No products yet")} />}
        />
        {state === "ready" && cursor ? (
          <div className="flex justify-center">
            <Button variant="secondary" disabled={more} onClick={() => { setMore(true); void load(cursor); }}>{bt("catalogue.more", "Show more")}</Button>
          </div>
        ) : null}
      </div>
      <ProductSheet
        item={items.find((item) => item.id === productId) ?? null}
        canOrder={b.canOrder}
        onClose={() => router.replace(pathname)}
        onAdd={async (id, qty) => {
          if (await b.addItems([{ productId: id, qty }])) router.replace(pathname);
        }}
      />
    </B2bPage>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <PlainButton type="button" aria-pressed={active} onClick={onClick} className={`rounded-full border px-3 py-1 text-small ${active ? "border-action bg-action-soft text-action-ink" : "border-border-strong bg-card text-ink-2 hover:border-ink-3"}`}>
      {children}
    </PlainButton>
  );
}

function ProductSheet({ item, canOrder, onClose, onAdd }: { item: CatalogueItemWire | null; canOrder: boolean; onClose: () => void; onAdd: (id: string, qty: number) => Promise<void> }) {
  const bt = useB2bText();
  const [tiers, setTiers] = useState<Tiers | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [qty, setQty] = useState(1);
  const id = item?.id ?? null;
  useEffect(() => {
    setTiers(null);
    setFailed(null);
    setQty(1);
    if (!id) return;
    let live = true;
    b2b<Tiers>(`${PUBLIC}/catalogue/${id}/tiers`).then((data) => live && setTiers(data)).catch((error) => live && setFailed(describeApiError(error, "")));
    return () => {
      live = false;
    };
  }, [id]);
  return (
    <Sheet open={Boolean(item)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="w-full sm:max-w-[480px]">
        {item ? (
          <>
            <SheetHeader>
              <SheetTitle>{item.name}</SheetTitle>
              <SheetDescription>{[item.sku, item.category].filter(Boolean).join(" · ")}</SheetDescription>
            </SheetHeader>
            <div className="flex flex-col gap-4 p-4">
              <p className="text-figure-m tabular-nums">
                {money(item.price, item.currency)}
                {item.listPrice !== null ? <span className="ms-2 text-small text-ink-3 line-through">{money(item.listPrice, item.currency)}</span> : null}
              </p>
              <section>
                <h3 className="mb-2 text-small font-medium">{bt("catalogue.tiers", "Price by quantity")}</h3>
                {failed ? <p className="text-small text-status-danger-ink">{failed || bt("common.loadFailed", "This did not load.")}</p> : null}
                {tiers ? (
                  <table className="w-full text-small">
                    <thead>
                      <tr className="text-ink-3">
                        <th className="py-1 text-start font-medium">{bt("catalogue.quantity", "Quantity")}</th>
                        <th className="py-1 text-end font-medium">{bt("catalogue.unitPrice", "Each")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tiers.tiers.map((tier) => (
                        <tr key={tier.minQty} className="border-t border-border">
                          <td className="py-1.5">{tier.minQty}+</td>
                          <td className="py-1.5 text-end tabular-nums">{money(tier.price, tiers.currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : failed ? null : (
                  <p className="text-small text-ink-3">{bt("common.loading", "Loading…")}</p>
                )}
              </section>
              {canOrder ? (
                <div className="flex items-center gap-3">
                  <QuantityStepper value={qty} min={1} onChange={setQty} label={item.name} />
                  <Button onClick={() => void onAdd(item.id, qty)}>{bt("catalogue.add", "Add to cart")}</Button>
                </div>
              ) : null}
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

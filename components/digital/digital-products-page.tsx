"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Coins } from "@/components/icons/i/coins";
import { FileDown } from "@/components/icons/i/file-down";
import { KeyRound } from "@/components/icons/i/key-round";
import { Plus } from "@/components/icons/i/plus";
import { Search } from "@/components/icons/i/search";
import { Webhook } from "@/components/icons/i/webhook";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { TableFrame } from "@/components/common/table-frame";
import { StatusMark } from "@/components/patterns/status-mark";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { cn } from "@/lib/utils";
import { listDigitalProducts, type DeliveryKind } from "./digital-client";
import { DigitalTabs, ErrorView, LoadingRows, PAGE_CLASS } from "./parts";
import { DELIVERY_WORDS, SETUP_STATES } from "./statuses";
import { num, useLoad } from "./use-load";

const ICONS: Record<DeliveryKind, typeof KeyRound> = { code: KeyRound, file: FileDown, provider: Webhook, credit: Coins };

/**
 * DG1 Digital goods (Products -> Digital goods), archetype A1: the products delivered as a code, a file, a provider call or a
 * credit, and whether each is ready. Underline tabs Products, Code pools (badge: pools running low) and Fulfilment. A row opens
 * its delivery setup (DG2); the primary starts today's product form with the kind Digital. Needs `digital.manage` and the plan
 * feature `digital_goods` (the route checks both; the page's own guard shows the no-permission state).
 */
export function DigitalProductsPage() {
  const tSafe = useFallbackTranslator(useTranslations());
  const router = useRouter();
  const fp = useCurrencyFormatter();
  const [search, setSearch] = useState("");
  const [readiness, setReadiness] = useState<"" | "ready" | "not_set_up">("");
  const [load, reload] = useLoad(() => listDigitalProducts({ ...(search.trim() ? { search: search.trim() } : {}), ...(readiness ? { readiness } : {}) }), [search, readiness], tSafe("cg3Dg.errorTitle", "Could not load this"));
  const rows = load.state === "ready" ? load.data.items : [];
  const filtered = Boolean(search.trim() || readiness);
  const create = (
    <Button asChild data-testid="digital-new">
      <Link href="/products/new?kind=digital">
        <Plus className="me-1.5 size-4" aria-hidden />
        {tSafe("cg3Dg.newProduct", "New digital product")}
      </Link>
    </Button>
  );

  return (
    <div className={PAGE_CLASS} data-testid="digital-products-page">
      <PageHeader title={tSafe("cg3Dg.title", "Digital goods")} count={load.state === "ready" ? rows.length : undefined} description={tSafe("cg3Dg.description", "Codes, downloads and top-ups delivered after a sale.")} primary={create} />
      <DigitalTabs active="products" lowPools={load.state === "ready" ? load.data.lowPools : 0} />
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <Input value={search} onChange={(event) => setSearch(event.target.value)} className="ps-9" placeholder={tSafe("cg3Dg.search", "Search products")} aria-label={tSafe("cg3Dg.search", "Search products")} />
        </div>
        <NativeSelect value={readiness} onChange={(event) => setReadiness(event.target.value as typeof readiness)} aria-label={tSafe("cg3Dg.readiness", "Setup")} className="w-44">
          <option value="">{tSafe("cg3Dg.anySetup", "Any setup")}</option>
          <option value="ready">{tSafe("cg3Dg.setup.ready", "Ready")}</option>
          <option value="not_set_up">{tSafe("cg3Dg.setup.notSetUp", "Not set up")}</option>
        </NativeSelect>
      </div>

      {load.state === "loading" ? (
        <LoadingRows />
      ) : load.state === "error" ? (
        <ErrorView message={load.message} onRetry={reload} />
      ) : rows.length === 0 ? (
        filtered ? (
          <EmptyState
            kind="filtered"
            icon={<Search />}
            title={tSafe("cg3Dg.noMatch", "Nothing matches")}
            primary={
              <Button
                variant="outline"
                onClick={() => {
                  setSearch("");
                  setReadiness("");
                }}
              >
                {tSafe("cg3Dg.clearFilters", "Clear filters")}
              </Button>
            }
          />
        ) : (
          <EmptyState kind="empty" icon={<KeyRound />} title={tSafe("cg3Dg.noProducts", "No digital products yet")} description={tSafe("cg3Dg.noProductsHelp", "Make a product with the kind Digital, then choose how it is delivered.")} primary={create} />
        )
      ) : (
        <TableFrame tableClassName="min-w-[820px]">
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("cg3Dg.col.product", "Product")}</TableHead>
              <TableHead>{tSafe("cg3Dg.col.delivery", "Delivery")}</TableHead>
              <TableHead className="text-end">{tSafe("cg3Dg.col.stock", "Stock")}</TableHead>
              <TableHead className="text-end">{tSafe("cg3Dg.col.sent", "Sent (30 days)")}</TableHead>
              <TableHead className="text-end">{tSafe("cg3Dg.col.failed", "Failed (30 days)")}</TableHead>
              <TableHead className="text-end">{tSafe("cg3Dg.col.price", "Price")}</TableHead>
              <TableHead className="w-24">
                <span className="sr-only">{tSafe("cg3Dg.col.actions", "Actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((item) => {
              const Icon = item.delivery ? ICONS[item.delivery] : null;
              const low = item.poolAvailable !== null && item.lowAlertAt !== null && item.poolAvailable <= item.lowAlertAt;
              return (
                <TableRow key={item.productId} className="cursor-pointer" onClick={() => router.push(`/products/digital/${item.productId}`)} data-testid={`digital-row-${item.productId}`}>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      {item.imageUrl ? <img src={item.imageUrl} alt="" className="size-8 shrink-0 rounded-control object-cover" /> : <span aria-hidden className="size-8 shrink-0 rounded-control bg-subtle" />}
                      <div className="min-w-0">
                        <Link href={`/products/digital/${item.productId}`} className="block truncate text-body font-medium text-ink underline-offset-4 hover:underline" onClick={(event) => event.stopPropagation()}>
                          {item.name}
                        </Link>
                        {item.sku ? <span className="text-caption text-ink-3">{item.sku}</span> : null}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    {item.delivery && Icon ? (
                      <span className="inline-flex items-center gap-2 text-small text-ink-2">
                        <Icon className="size-4" aria-hidden />
                        {tSafe(`cg3Dg.delivery.${item.delivery}`, DELIVERY_WORDS[item.delivery])}
                        {!item.ready ? <StatusMark entry={SETUP_STATES.not_set_up} look="dot" label={tSafe("cg3Dg.setup.notSetUp", "Not set up")} /> : null}
                      </span>
                    ) : (
                      <StatusMark entry={SETUP_STATES.not_set_up} label={tSafe("cg3Dg.setup.notSetUp", "Not set up")} />
                    )}
                  </TableCell>
                  <TableCell className={cn("text-end tabular-nums", low && "text-status-warning-ink")}>
                    {item.delivery === "code" && item.poolAvailable !== null ? (
                      <>
                        {tSafe("cg3Dg.codesLeft", "{n} codes left", { n: item.poolAvailable })}
                        {low ? <span className="ms-1 font-medium">{tSafe("cg3Dg.low", "Low")}</span> : null}
                      </>
                    ) : (
                      "–"
                    )}
                  </TableCell>
                  <TableCell className="text-end tabular-nums">{item.sent30}</TableCell>
                  <TableCell className={cn("text-end tabular-nums", item.failed30 > 0 && "text-status-danger-ink")}>{item.failed30}</TableCell>
                  <TableCell className="text-end tabular-nums">{fp(num(item.price))}</TableCell>
                  {/* B4: the row's next step, always there: set up what is not ready, else open it. */}
                  <TableCell className="text-end">
                    <Button variant="ghost" size="sm" asChild className="text-ink-2 hover:text-foreground">
                      <Link href={`/products/digital/${item.productId}`} onClick={(event) => event.stopPropagation()}>
                        {item.ready ? tSafe("cg3Dg.openAction", "Open") : tSafe("cg3Dg.setUpAction", "Set up")}
                      </Link>
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </TableFrame>
      )}
    </div>
  );
}

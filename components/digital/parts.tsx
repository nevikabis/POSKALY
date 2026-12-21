"use client";

import { CircleAlert } from "@/components/icons/i/circle-alert";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs } from "@/components/ui/tabs";
import { EmptyState } from "@/components/common/empty-state";
import { PAGE_WIDTHS, PageShell } from "@/components/common/page-shell";
import { cn } from "@/lib/utils";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { useShell } from "@/components/shell/shell-provider";

/** CG3 W3-T7: parts the screens of digital goods and rentals share. */

/**
 * DG1, DG3 and DG5 are the underline tabs of one entry in the Products sidebar ("Digital goods"). BT T2 Digital Goods (D-772):
 * a fourth, Review, while the business has the type-only feature `digital.review` (a digital goods shop).
 */
export function DigitalTabs({ active, lowPools = 0 }: { active: "products" | "pools" | "fulfilments" | "review" | "margin" | "claims"; lowPools?: number }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const router = useRouter();
  const features = useShell()?.features;
  const review = active === "review" || active === "claims" || features === undefined || features.includes("digital.review");
  // BT T4/T5 Digital Goods (D-762): Margin (every digital shop) and Claims (a digital goods shop's, digital.review).
  const href = { products: "/products/digital", pools: "/products/digital/pools", fulfilments: "/products/digital/fulfilments", review: "/products/digital/review", margin: "/products/digital/margin", claims: "/products/digital/claims" } as const;
  return (
    <Tabs value={active} onValueChange={(value) => router.push(href[value as keyof typeof href])}>
      <UnderlineTabsList>
        <UnderlineTabsTrigger value="products">{tSafe("cg3Dg.tabs.products", "Products")}</UnderlineTabsTrigger>
        <UnderlineTabsTrigger value="pools" count={lowPools}>
          {tSafe("cg3Dg.tabs.pools", "Code pools")}
        </UnderlineTabsTrigger>
        <UnderlineTabsTrigger value="fulfilments">{tSafe("cg3Dg.tabs.fulfilments", "Fulfilment")}</UnderlineTabsTrigger>
        {review ? <UnderlineTabsTrigger value="review">{tSafe("digitalReview.tab", "Review")}</UnderlineTabsTrigger> : null}
        <UnderlineTabsTrigger value="margin">{tSafe("btDg.tabs.margin", "Margin")}</UnderlineTabsTrigger>
        {review ? <UnderlineTabsTrigger value="claims">{tSafe("btDg.tabs.claims", "Claims")}</UnderlineTabsTrigger> : null}
      </UnderlineTabsList>
    </Tabs>
  );
}

export function ErrorView({ message, onRetry, title }: { message: string; onRetry: () => void; title?: string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <EmptyState
      kind="empty"
      icon={<CircleAlert />}
      tone="danger"
      title={title ?? tSafe("cg3Dg.errorTitle", "Could not load this")}
      description={message}
      primary={
        <Button variant="outline" onClick={onRetry}>
          {tSafe("cg3Dg.retry", "Try again")}
        </Button>
      }
    />
  );
}

export function LoadingRows({ rows = 6 }: { rows?: number }) {
  return (
    <div className="space-y-2" aria-busy="true" data-testid="cg3-loading">
      {Array.from({ length: rows }, (_, row) => (
        <Skeleton key={row} className="h-11 w-full" />
      ))}
    </div>
  );
}

/** The no-permission state of every page (design/IN-DG.md § Rules for this file). */
export function NoAccess({ page, permission }: { page: string; permission: string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <PageShell data-testid="cg3-forbidden">
      <EmptyState kind="forbidden" title={tSafe("cg3Dg.noAccess", "You do not have access to {page}", { page })} description={tSafe("cg3Dg.noAccessHelp", "Ask an owner or administrator for the {permission} permission.", { permission })} />
    </PageShell>
  );
}

/** The digital pages' frame: the shell's list width with its 24px rhythm, and no padding or width of their own (B1). A form root cannot be a `PageShell` div, so the class is shared. */
export const PAGE_CLASS = cn("min-w-0 space-y-6", PAGE_WIDTHS.list);

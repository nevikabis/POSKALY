"use client";

import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { DateCell } from "@/components/ui/data-table";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { GoodsReceiptListRow } from "@/lib/purchasing/goods-receipts";
import { useCurrency } from "@/providers/currency-provider";

/** A return starts from the receipt the goods came on: the latest receipts to choose from. */
export function ReturnReceiptChooser({ receipts }: { receipts: GoodsReceiptListRow[] }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { formatPrice } = useCurrency();
  return (
    <PageShell width="form" data-testid="return-receipt-chooser">
      <PageHeader
        title={tSafe("purchasing.returns.form.pageTitle", "New purchase return")}
        description={tSafe("purchasing.returns.chooseTitle", "Which goods receipt did they come on?")}
        secondary={[
          <Button key="cancel" variant="secondary" asChild>
            <Link href="/purchases/returns">{tSafe("common.cancel", "Cancel")}</Link>
          </Button>,
        ]}
      />
      {receipts.length === 0 ? (
        <Card>
          <EmptyState
            kind="empty"
            variant="inline"
            title={tSafe("purchasing.receipts.empty", "No goods received yet")}
            description={tSafe("purchasing.returns.chooseNone", "Goods go back against a receipt, so record one first.")}
          />
        </Card>
      ) : (
        <Card>
          <CardContent>
            <p className="pb-2 text-small text-ink-2">
              {tSafe("purchasing.returns.chooseHint", "Goods go back against the receipt they arrived on. The latest receipts:")}
            </p>
            <ul className="divide-y divide-border text-small">
              {receipts.map((receipt) => (
                <li key={receipt.id}>
                  <Link
                    href={`/purchases/returns/new?receipt=${receipt.id}`}
                    className="-mx-3 flex min-h-12 flex-wrap items-center gap-x-4 gap-y-1 rounded-control px-3 py-2 transition-colors hover:bg-muted/50"
                  >
                    <span className="w-32 shrink-0 font-mono font-medium">{receipt.number}</span>
                    <span className="min-w-0 flex-1 basis-40 truncate">
                      {receipt.supplier.name} · {receipt.location.name}
                    </span>
                    <span className="shrink-0 text-ink-2">
                      <DateCell date={receipt.receivedAt} format="medium" />
                    </span>
                    <span className="w-24 shrink-0 text-end tabular-nums">{formatPrice(receipt.totalValue)}</span>
                    <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-3 rtl:rotate-180" />
                  </Link>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </PageShell>
  );
}

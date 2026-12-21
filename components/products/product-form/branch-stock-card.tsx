"use client";

import { Fragment } from "react";
import { useTranslations } from "next-intl";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableFrame, TOTAL_ROW } from "@/components/common/table-frame";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { ProductBranchStock } from "@/lib/products/product-branch-stock";
import { cn } from "@/lib/utils";

function qtyText(qty: number, decimals: number): string {
  return decimals > 0 ? String(Number(qty.toFixed(decimals))) : String(Math.round(qty));
}

/**
 * G4 (branch scope audit): the product's stock at each branch the viewer
 * works at, per variant when it has them, with the total of those branches.
 * Read-only: stock changes through Inventory (adjustments, counts, transfers).
 */
export function ProductBranchStockCard({
  branches,
  decimals,
  unitSymbol,
  scoped,
}: {
  branches: ProductBranchStock[];
  decimals: number;
  unitSymbol?: string;
  /** The viewer works at some branches only: the total is theirs, not the business's. */
  scoped: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  if (branches.length === 0) return null;
  const total = branches.reduce((sum, branch) => sum + branch.onHand, 0);
  const hasVariants = branches.some((branch) => branch.variants.length > 0);
  const unit = unitSymbol ? ` ${unitSymbol}` : "";

  return (
    <Card className="gap-2" data-testid="product-branch-stock">
      <CardHeader>
        <CardTitle>{tSafe("catalog.productForm.branchStock.title", "Stock by branch")}</CardTitle>
        <CardDescription>
          {scoped
            ? tSafe("catalog.productForm.branchStock.scopedHint", "At the branches you work at. Change stock in Inventory.")
            : tSafe("catalog.productForm.branchStock.hint", "On hand at each branch. Change stock in Inventory.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <TableFrame>
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("catalog.productForm.branchStock.branch", "Branch")}</TableHead>
              <TableHead className="text-end">{tSafe("catalog.productForm.branchStock.onHand", "On hand")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {branches.map((branch) => (
              <Fragment key={branch.locationId}>
                {/* With variants a branch and its variant lines read as one block, without lines between them. */}
                <TableRow className={cn(hasVariants && "border-0")}>
                  <TableCell className="font-medium">
                    {branch.name}
                    {branch.isDefault ? (
                      <span className="ms-1.5 text-xs font-normal text-muted-foreground">· {tSafe("catalog.productForm.branchStock.default", "Default")}</span>
                    ) : null}
                  </TableCell>
                  <TableCell className={cn("text-end tabular-nums font-medium", branch.onHand <= 0 && "text-status-danger-ink")}>
                    {qtyText(branch.onHand, decimals)}
                    {unit}
                  </TableCell>
                </TableRow>
                {branch.variants.map((variant) => (
                  <TableRow key={variant.variantId} className="border-0 text-muted-foreground">
                    <TableCell className="py-1 ps-8 text-xs">{variant.name}</TableCell>
                    <TableCell className={cn("py-1 text-end text-xs tabular-nums", variant.onHand <= 0 && "text-status-danger-ink")}>
                      {qtyText(variant.onHand, decimals)}
                    </TableCell>
                  </TableRow>
                ))}
              </Fragment>
            ))}
          </TableBody>
          {branches.length > 1 ? (
            <tfoot>
              <TableRow className={TOTAL_ROW}>
                <TableCell>
                  {scoped
                    ? tSafe("catalog.productForm.branchStock.yourTotal", "Your branches")
                    : tSafe("catalog.productForm.branchStock.total", "All branches")}
                </TableCell>
                <TableCell className="text-end tabular-nums">
                  {qtyText(total, decimals)}
                  {unit}
                </TableCell>
              </TableRow>
            </tfoot>
          ) : null}
        </TableFrame>
      </CardContent>
    </Card>
  );
}

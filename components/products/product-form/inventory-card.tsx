"use client";

import { useTranslations } from "next-intl";
import { useWatch, type UseFormReturn } from "react-hook-form";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useShell } from "@/components/shell/shell-provider";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { generateBarcode, generateSku } from "@/lib/products/codes";
import { MAX_EXPIRY_ALERT_DAYS, MAX_SHELF_LIFE_DAYS } from "@/lib/inventory/batch-number";
import { kindHoldsStock } from "@/lib/products/product-kinds";
import type { ProductFormUnit } from "@/lib/products/form-options-types";
import { NONE, type ProductFormData } from "@/components/products/product-form/schema";
import { useLeavesOutGoodsFields } from "@/components/products/product-form/service-trade";

interface InventoryCardProps {
  form: UseFormReturn<ProductFormData>;
  units: ProductFormUnit[];
  hasVariants: boolean;
  variantCount: number;
  /** Barcodes the variants already hold, so a generated one is never a repeat. */
  variantBarcodes: string[];
  /** The stock cache across branches, shown read-only on an existing product. */
  stockOnHand?: number;
  /** BT port wave 4: the shop sells on installments: show "Sell on installments". */
  installmentsOn?: boolean;
  /** BT Wholesale QA (posmic D-804): a product not saved yet (its packs come once it is). */
  isNew?: boolean;
}

/**
 * Identity and stock policy: SKU, barcode, unit of measure, whether stock is
 * tracked, whether the till may sell below zero, and the reorder point.
 * Stock itself is never typed here — it moves through the stock ledger
 * (receiving, adjustments, counts, sales).
 */
export function InventoryCard({ form, units, hasVariants, variantCount, variantBarcodes, stockOnHand, installmentsOn = false, isNew = false }: InventoryCardProps) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const kind = useWatch({ control: form.control, name: "kind" });
  const trackStock = useWatch({ control: form.control, name: "trackStock" });
  const name = useWatch({ control: form.control, name: "name" });
  const unitId = useWatch({ control: form.control, name: "unitId" });
  const scaleCode = useWatch({ control: form.control, name: "scaleCode" });
  const trackBatches = useWatch({ control: form.control, name: "trackBatches" });
  const trackSerials = useWatch({ control: form.control, name: "trackSerials" });
  const holdsStock = kindHoldsStock(kind);
  // CRM 2 P43: only a weighed item (a unit with decimals) takes a scale code; one already set stays visible to be cleared.
  const weighed = (units.find((unit) => unit._id === unitId)?.decimals ?? 0) > 0;
  const showScaleCode = !hasVariants && kind !== "combo" && kind !== "gift_card" && (weighed || Boolean(scaleCode));
  // A restaurant's dishes take no retail fields (barcode, batches, serials); one already set on a product stays visible.
  const restaurant = useShell().industry === "restaurant";
  const barcode = useWatch({ control: form.control, name: "barcode" });
  // A salon's or a clinic's service is never scanned or measured: no barcode, standard, source or unit of measure.
  const goodsFieldsOut = useLeavesOutGoodsFields(kind);
  const showBarcode = !hasVariants && !goodsFieldsOut && (!restaurant || Boolean(barcode));
  const showBatches = !restaurant || trackBatches;
  const showSerials = !restaurant || trackSerials;

  return (
    <Card className="gap-2">
      <CardHeader>
        <CardTitle>{t("admin.productForm.sections.inventory")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {hasVariants ? (
          <div className="rounded-lg border border-dashed bg-muted/40 p-4 text-sm">
            <div className="font-medium text-foreground">{tSafe("catalog.productForm.variantCodesTitle", "SKU and barcode are managed per variant")}</div>
            <div className="mt-1 text-muted-foreground">
              {tSafe(
                "catalog.productForm.variantCodesHelp",
                "Each of the {count} variants has its own SKU and barcode — set them in the Variants section.",
                { count: variantCount },
              )}
            </div>
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <FormField
            control={form.control}
            name="sku"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t("admin.productForm.fields.sku")}</FormLabel>
                <div className="flex gap-2">
                  <FormControl>
                    <Input placeholder={t("admin.productForm.placeholders.sku")} {...field} value={field.value ?? ""} />
                  </FormControl>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="shrink-0"
                    aria-label={tSafe("catalog.productForm.generateSku", "Generate a SKU")}
                    title={tSafe("catalog.productForm.generateSku", "Generate a SKU")}
                    onClick={() => form.setValue("sku", generateSku(name || "product"), { shouldDirty: true })}
                  >
                    <RefreshCw className="h-4 w-4" />
                  </Button>
                </div>
                <FormMessage />
              </FormItem>
            )}
          />

          {showBarcode ? (
            <FormField
              control={form.control}
              name="barcode"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("admin.productForm.fields.barcode")}</FormLabel>
                  <div className="flex gap-2">
                    <FormControl>
                      <Input
                        placeholder={tSafe("catalog.productForm.barcodePlaceholder", "Scan or type; empty makes one on save")}
                        autoComplete="off"
                        {...field}
                        value={field.value ?? ""}
                      />
                    </FormControl>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="shrink-0"
                      aria-label={tSafe("catalog.productForm.generateBarcode", "Generate a barcode")}
                      title={tSafe("catalog.productForm.generateBarcode", "Generate a barcode")}
                      onClick={() => {
                        form.setValue("barcode", generateBarcode(variantBarcodes), { shouldDirty: true });
                        form.setValue("barcodeFormat", "ean13", { shouldDirty: true });
                        form.setValue("barcodeSource", "internal", { shouldDirty: true });
                      }}
                    >
                      <RefreshCw className="h-4 w-4" />
                    </Button>
                  </div>
                  <FormMessage />
                </FormItem>
              )}
            />
          ) : null}
        </div>

        {showBarcode ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <FormField
              control={form.control}
              name="barcodeFormat"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{tSafe("catalog.productForm.barcodeStandard", "Barcode standard")}</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="auto">{tSafe("catalog.productForm.barcodeAuto", "Auto-detect")}</SelectItem>
                      <SelectItem value="ean13">EAN-13 / GTIN-13</SelectItem>
                      <SelectItem value="upca">UPC-A / GTIN-12</SelectItem>
                      <SelectItem value="gtin14">GTIN-14</SelectItem>
                      <SelectItem value="code128">{tSafe("catalog.productForm.barcodeCode128", "Code 128 (internal)")}</SelectItem>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="barcodeSource"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{tSafe("catalog.productForm.barcodeSource", "Barcode source")}</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="unspecified">{tSafe("catalog.productForm.barcodeSourceUnspecified", "Not specified")}</SelectItem>
                      <SelectItem value="manufacturer">{tSafe("catalog.productForm.barcodeSourceManufacturer", "Printed by the manufacturer")}</SelectItem>
                      <SelectItem value="gs1">{tSafe("catalog.productForm.barcodeSourceGs1", "Issued to us by GS1")}</SelectItem>
                      <SelectItem value="internal">{tSafe("catalog.productForm.barcodeSourceInternal", "Internal (this business only)")}</SelectItem>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
        ) : null}

        {/* A combo is sold in whole combos; its items keep their own units. */}
        {kind !== "combo" && !goodsFieldsOut ? (
          <FormField
            control={form.control}
            name="unitId"
            render={({ field }) => (
              <FormItem className="max-w-sm">
                <FormLabel>{tSafe("catalog.productForm.unit", "Unit of measure")}</FormLabel>
                <Select value={field.value} onValueChange={field.onChange}>
                  <FormControl>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    <SelectItem value={NONE}>{tSafe("catalog.productForm.unitPiece", "Piece (whole numbers)")}</SelectItem>
                    {units.map((unit) => (
                      <SelectItem key={unit._id} value={unit._id}>
                        {unit.name} ({unit.symbol})
                        {unit.decimals > 0
                          ? ` — ${tSafe("catalog.productForm.unitDecimals", "{count} decimals", { count: unit.decimals })}`
                          : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {tSafe("catalog.productForm.unitHelp", "Decides what a quantity may look like at the POS: 3 decimals sells 0.250 kg.")}
                </p>
                {/* BT Wholesale QA (posmic D-804): a new product's packs (a carton of 24) are added on its page once it is saved. */}
                {isNew ? (
                  <p className="text-xs text-muted-foreground" data-packs-after-save="">
                    {tSafe("catalog.productForm.packsAfterSave", "Bought or sold in cartons or boxes too? Save the product, then add its packs on its page.")}
                  </p>
                ) : null}
                <FormMessage />
              </FormItem>
            )}
          />
        ) : null}

        {showScaleCode ? (
          <FormField
            control={form.control}
            name="scaleCode"
            render={({ field }) => (
              <FormItem className="max-w-sm">
                <FormLabel>{t("products.scaleCode")}</FormLabel>
                <FormControl>
                  <Input inputMode="numeric" autoComplete="off" maxLength={6} placeholder="01234" {...field} value={field.value ?? ""} />
                </FormControl>
                <p className="text-xs text-muted-foreground">{t("products.scaleCodeHelp")}</p>
                <FormMessage />
              </FormItem>
            )}
          />
        ) : null}

        {holdsStock ? (
          <>
            <FormField
              control={form.control}
              name="trackStock"
              render={({ field }) => (
                <FormItem className="flex items-center justify-between gap-4 rounded-lg border p-3">
                  <div className="space-y-0.5">
                    <FormLabel>{t("admin.productForm.fields.trackQuantity")}</FormLabel>
                    <p className="text-xs font-normal text-muted-foreground">
                      {tSafe("catalog.productForm.trackStockHelp", "Count this product's stock per branch. Off: it is never out of stock.")}
                    </p>
                  </div>
                  <FormControl>
                    <Switch checked={field.value} onCheckedChange={field.onChange} />
                  </FormControl>
                </FormItem>
              )}
            />
            {trackStock ? (
              <>
                <FormField
                  control={form.control}
                  name="allowNegative"
                  render={({ field }) => (
                    <FormItem className="flex items-center justify-between gap-4 rounded-lg border p-3">
                      <div className="space-y-0.5">
                        <FormLabel>{tSafe("catalog.productForm.allowNegative", "Sell below zero at the POS")}</FormLabel>
                        <p className="text-xs font-normal text-muted-foreground">
                          {tSafe(
                            "catalog.productForm.allowNegativeHelp",
                            "The POS keeps selling when stock runs out and reports the oversold units. The back office never goes below zero.",
                          )}
                        </p>
                      </div>
                      <FormControl>
                        <Switch checked={field.value} onCheckedChange={field.onChange} />
                      </FormControl>
                    </FormItem>
                  )}
                />
                {/* G11: units kept by batch, sold soonest-expiry first. */}
                {showBatches ? (
                <FormField
                  control={form.control}
                  name="trackBatches"
                  render={({ field }) => (
                    <FormItem className="flex items-center justify-between gap-4 rounded-lg border p-3">
                      <div className="space-y-0.5">
                        <FormLabel>{tSafe("catalog.productForm.trackBatches", "Track batches and expiry")}</FormLabel>
                        <p className="text-xs font-normal text-muted-foreground">
                          {tSafe(
                            "catalog.productForm.trackBatchesHelp",
                            "Goods are received with a batch number and expiry date. Sales take the batch that expires first, and expired batches are not sold unless someone allowed to says so.",
                          )}
                        </p>
                      </div>
                      <FormControl>
                        <Switch checked={field.value} disabled={trackSerials} onCheckedChange={field.onChange} />
                      </FormControl>
                    </FormItem>
                  )}
                />
                ) : null}
                {/* A batch's made day (MFG) plus the shelf life gives its expiry when none is typed. */}
                {trackBatches ? (
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <FormField
                    control={form.control}
                    name="shelfLifeDays"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{tSafe("catalog.productForm.shelfLifeDays", "Shelf life (days)")}</FormLabel>
                        <FormControl>
                          <NumberInput
                            min={1}
                            max={MAX_SHELF_LIFE_DAYS}
                            step={1}
                            placeholder="—"
                            value={field.value}
                            onValueChange={field.onChange}
                            data-testid="product-shelf-life-days"
                          />
                        </FormControl>
                        <p className="text-xs text-muted-foreground">
                          {tSafe(
                            "catalog.productForm.shelfLifeDaysHelp",
                            "Optional. When a batch is received with only its manufacture date, the expiry is filled in as that date plus these days.",
                          )}
                        </p>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  {/* The morning digest names a batch this many days before it expires. */}
                  <FormField
                    control={form.control}
                    name="expiryAlertDays"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{tSafe("catalog.productForm.expiryAlertDays", "Expiry alert (days before)")}</FormLabel>
                        <FormControl>
                          <NumberInput
                            min={1}
                            max={MAX_EXPIRY_ALERT_DAYS}
                            step={1}
                            placeholder="—"
                            value={field.value}
                            onValueChange={field.onChange}
                            data-testid="product-expiry-alert-days"
                          />
                        </FormControl>
                        <p className="text-xs text-muted-foreground">
                          {tSafe(
                            "catalog.productForm.expiryAlertDaysHelp",
                            "Optional. The expiry alert names this item's batches this many days before they expire. Empty uses Settings → Notifications.",
                          )}
                        </p>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  </div>
                ) : null}
                {/* CRM 2 P34: one serial (IMEI) per unit; whole units, never with batches. */}
                {showSerials ? (
                <FormField
                  control={form.control}
                  name="trackSerials"
                  render={({ field }) => (
                    <FormItem className="flex items-center justify-between gap-4 rounded-lg border p-3">
                      <div className="space-y-0.5">
                        <FormLabel>{t("products.serials.track")}</FormLabel>
                        <p className="text-xs font-normal text-muted-foreground">
                          {weighed ? t("products.serials.wholeUnits") : trackBatches ? t("products.serials.notWithBatches") : t("products.serials.trackHelp")}
                        </p>
                        <FormMessage />
                      </div>
                      <FormControl>
                        <Switch checked={field.value} disabled={!field.value && (trackBatches || weighed)} onCheckedChange={field.onChange} data-testid="product-track-serials" />
                      </FormControl>
                    </FormItem>
                  )}
                />
                ) : null}
                {trackSerials || form.getValues("warrantyMonths") !== undefined ? (
                  <FormField
                    control={form.control}
                    name="warrantyMonths"
                    render={({ field }) => (
                      <FormItem className="max-w-sm">
                        <FormLabel>{t("products.serials.warranty")}</FormLabel>
                        <FormControl>
                          <NumberInput min={1} max={600} step={1} placeholder="—" value={field.value} onValueChange={field.onChange} data-testid="product-warranty-months" />
                        </FormControl>
                        <p className="text-xs text-muted-foreground">{t("products.serials.warrantyHelp")}</p>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                ) : null}
                {/* BT port wave 4 (posmic CG3 W3-T1): sold on installments; the till and the application offer only these. */}
                {installmentsOn ? (
                  <FormField
                    control={form.control}
                    name="installmentEligible"
                    render={({ field }) => (
                      <FormItem className="flex items-center justify-between gap-4 rounded-lg border p-3">
                        <div className="space-y-0.5">
                          <FormLabel>{tSafe("cg3InProduct.eligible", "Sell on installments")}</FormLabel>
                          <p className="text-xs font-normal text-muted-foreground">{tSafe("cg3InProduct.eligibleLine", "Offered at the till when a customer pays over time.")}</p>
                        </div>
                        <FormControl>
                          <Switch checked={field.value} onCheckedChange={field.onChange} />
                        </FormControl>
                      </FormItem>
                    )}
                  />
                ) : null}
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <FormField
                    control={form.control}
                    name="reorderLevel"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{tSafe("catalog.productForm.reorderLevel", "Reorder level")}</FormLabel>
                        <FormControl>
                          <NumberInput min={0} step="any" placeholder="—" value={field.value} onValueChange={field.onChange} />
                        </FormControl>
                        <p className="text-xs text-muted-foreground">
                          {tSafe("catalog.productForm.reorderLevelHelp", "Low-stock alert below this. A branch may set its own.")}
                        </p>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  {typeof stockOnHand === "number" ? (
                    <div className="space-y-2">
                      <div className="text-sm font-medium">{tSafe("catalog.productForm.onHand", "On hand (all branches)")}</div>
                      <div className="flex h-9 items-center rounded-md border bg-muted/40 px-3 text-sm tabular-nums">{stockOnHand}</div>
                      <p className="text-xs text-muted-foreground">
                        {tSafe("catalog.productForm.onHandHelp", "Stock changes through receiving, adjustments and counts.")}
                      </p>
                    </div>
                  ) : null}
                </div>
              </>
            ) : null}
          </>
        ) : (
          <div className="rounded-lg border border-dashed bg-muted/40 p-3 text-sm text-muted-foreground">
            {kind === "gift_card"
              ? tSafe("catalog.productForm.giftCardNoStock", "A gift card holds no stock: its value is chosen at the POS.")
              : kind === "combo"
                ? tSafe("catalog.productForm.comboNoStock", "A combo holds no stock of its own: how many can be sold is what its items' stock allows.")
                : tSafe("catalog.productForm.serviceNoStock", "A service holds no stock: it is never out of stock.")}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

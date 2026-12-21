"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Image as ImageIcon } from "@/components/icons/i/image";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { CurrencyNumberInput } from "@/components/ui/currency-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { AppImage } from "@/components/ui/app-image";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { cn } from "@/lib/utils";
import { generateBarcode } from "@/lib/products/codes";
import {
  collectVariantBarcodes,
  collectVariantSkus,
  generateVariantSku,
  type MediaItem,
  type ProductVariant,
} from "@/components/products/variants-manager/helpers";

/**
 * A stock cache for display: up to 3 decimals (a unit may be weighed), "—"
 * when unknown. Locale-free, so the server and browser render the same text.
 */
export function formatStock(stock: number | undefined): string {
  return typeof stock === "number" && Number.isFinite(stock)
    ? String(Math.round(stock * 1000) / 1000)
    : "—";
}

export function ImageSelectorModal({
  open,
  onClose,
  mediaItems,
  selectedId,
  onSelect,
  isBulk = false,
  bulkCount = 0,
}: {
  open: boolean;
  onClose: () => void;
  mediaItems: MediaItem[];
  selectedId?: string;
  onSelect: (id: string | undefined) => void;
  isBulk?: boolean;
  bulkCount?: number;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="gap-6 sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="text-xl">
            {isBulk
              ? bulkCount === 1
                ? tSafe("catalog.variants.selectImageForOne", "Select image for 1 variant")
                : tSafe("catalog.variants.selectImageForMany", "Select image for {count} variants", {
                    count: bulkCount,
                  })
              : tSafe("catalog.variants.selectVariantImage", "Select variant image")}
          </DialogTitle>
          <DialogDescription>
            {tSafe("catalog.variants.selectImageHelp", "Pick an image from the product media gallery.")}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          {/* Existing Media Grid */}
          {mediaItems.length > 0 && (
            <div className="grid max-h-[60vh] grid-cols-3 gap-4 overflow-y-auto pe-1 scrollbar-none [&::-webkit-scrollbar]:hidden hover:scrollbar-thin hover:[scrollbar-color:var(--border)_transparent] hover:[&::-webkit-scrollbar]:block hover:[&::-webkit-scrollbar]:w-1.5 hover:[&::-webkit-scrollbar-track]:bg-transparent hover:[&::-webkit-scrollbar-thumb]:rounded-full hover:[&::-webkit-scrollbar-thumb]:bg-border/50">
              <button
                type="button"
                onClick={() => {
                  onSelect(undefined);
                  onClose();
                }}
                className={cn(
                  "flex aspect-square items-center justify-center rounded-2xl border border-dashed bg-muted/40 text-sm font-medium text-muted-foreground transition-all hover:bg-muted",
                  !selectedId
                    ? "border-primary ring-2 ring-primary/30"
                    : "border-border",
                )}
              >
                {tSafe("catalog.variants.noImage", "None")}
              </button>
              {mediaItems.map((m) => (
                <button
                  key={m._id}
                  type="button"
                  aria-label={m.alt || tSafe("catalog.variants.productImage", "Product image")}
                  aria-pressed={selectedId === m._id}
                  onClick={() => {
                    onSelect(m._id);
                    onClose();
                  }}
                  className={cn(
                    "group relative aspect-square overflow-hidden rounded-2xl border bg-muted transition-all hover:shadow-md",
                    selectedId === m._id
                      ? "border-primary ring-2 ring-primary/40"
                      : "border-border hover:border-foreground/20",
                  )}
                >
                  <AppImage
                    src={m.url}
                    alt={m.alt || ""}
                    fill
                    sizes="160px"
                    className="object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                  />
                </button>
              ))}
            </div>
          )}

          {/* Empty state */}
          {mediaItems.length === 0 && (
            <p className="text-center text-sm text-muted-foreground py-4">
              {tSafe(
                "catalog.variants.noProductMedia",
                "No product media available. Upload images in the Media section first.",
              )}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

type BarcodeFormatChoice = "auto" | NonNullable<ProductVariant["barcodeFormat"]>;
type BarcodeSourceChoice = "unspecified" | NonNullable<ProductVariant["barcodeSource"]>;

export function VariantEditModal({
  variant,
  variants,
  open,
  onClose,
  onUpdate,
  onRemove,
  mediaItems = [],
  canViewCost = false,
  currencySymbol = "",
  skuBase,
}: {
  variant: ProductVariant | null;
  variants: ProductVariant[];
  open: boolean;
  onClose: () => void;
  onUpdate: (variant: ProductVariant) => void;
  onRemove: (variantId: string) => void;
  mediaItems?: MediaItem[];
  canViewCost?: boolean;
  currencySymbol?: string;
  skuBase?: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [createVariant, setCreateVariant] = useState(true);
  const [price, setPrice] = useState<number | undefined>(() =>
    variant?.price ? variant.price : undefined,
  );
  const [comparePrice, setComparePrice] = useState<number | undefined>(
    () => variant?.comparePrice,
  );
  const [cost, setCost] = useState<number | undefined>(() => variant?.cost);
  const [reorderLevel, setReorderLevel] = useState<number | undefined>(
    () => variant?.reorderLevel,
  );
  const [mediaId, setMediaId] = useState<string | undefined>(() => variant?.mediaId);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [sku, setSku] = useState(() => variant?.sku || "");
  const [barcode, setBarcode] = useState(() => variant?.barcode || "");
  const [barcodeFormat, setBarcodeFormat] = useState<BarcodeFormatChoice>(
    () => variant?.barcodeFormat || "auto",
  );
  const [barcodeSource, setBarcodeSource] = useState<BarcodeSourceChoice>(
    () => variant?.barcodeSource || "unspecified",
  );

  const profit =
    typeof price === "number" && price > 0 && typeof cost === "number"
      ? price - cost
      : null;
  const margin =
    profit !== null && typeof price === "number" && price > 0
      ? (profit / price) * 100
      : null;
  const trimmedBarcode = barcode.trim();
  // Two variants of one product can never share a barcode: the till could not
  // tell which one was scanned.
  const duplicateBarcode =
    Boolean(variant) &&
    trimmedBarcode !== "" &&
    collectVariantBarcodes(variants, variant?.id).has(trimmedBarcode);
  const mediaUrl = mediaItems.find((m) => m._id === mediaId)?.url;

  const handleAutoGenerateInventory = () => {
    if (!variant) return;
    const usedBarcodes = collectVariantBarcodes(variants, variant.id);
    setSku(
      generateVariantSku(variant, skuBase, collectVariantSkus(variants, variant.id)),
    );
    setBarcode(generateBarcode(usedBarcodes));
    setBarcodeFormat("ean13");
    setBarcodeSource("internal");
  };

  const handleDone = () => {
    if (!variant) return;

    if (!createVariant) {
      onRemove(variant.id);
      onClose();
      return;
    }
    if (duplicateBarcode) return;

    onUpdate({
      ...variant,
      price: Math.max(0, price ?? 0),
      comparePrice:
        typeof comparePrice === "number" ? Math.max(0, comparePrice) : undefined,
      // Without products.view_cost the cost is never shown, so it is never
      // touched either: whatever the variant held passes through.
      cost: canViewCost
        ? typeof cost === "number"
          ? Math.max(0, cost)
          : undefined
        : variant.cost,
      reorderLevel:
        typeof reorderLevel === "number" ? Math.max(0, reorderLevel) : undefined,
      mediaId,
      sku: sku.trim(),
      barcode: trimmedBarcode || undefined,
      barcodeFormat: barcodeFormat === "auto" ? undefined : barcodeFormat,
      barcodeSource:
        barcodeSource === "unspecified" ? undefined : barcodeSource,
    });
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <DialogContent className="max-h-[90vh] gap-0 overflow-y-auto p-0 sm:max-w-[620px]">
        <DialogHeader className="border-b px-4 py-4">
          <DialogTitle className="text-base">
            {variant?.name
              ? tSafe("catalog.variants.editVariantTitle", "Edit {name}", { name: variant.name })
              : tSafe("catalog.variants.editVariantFallback", "Edit variant")}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {tSafe(
              "catalog.variants.editVariantDescription",
              "Edit this variant's picture, price, compare-at price, SKU, barcode and reorder level.",
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-0">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-4">
            <Label className="flex items-center gap-2 text-sm font-normal">
              <input
                type="checkbox"
                checked={createVariant}
                onChange={(event) => setCreateVariant(event.target.checked)}
                className="h-4 w-4 rounded border-status-neutral-line accent-foreground"
              />
              {tSafe("catalog.variants.createThisVariant", "Create this variant")}
            </Label>

            {/* Picture — opens the product media gallery picker */}
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">
                {tSafe("catalog.variants.picture", "Picture")}
              </span>
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                title={tSafe("catalog.variants.selectImageTitle", "Select image from product media")}
                aria-label={tSafe("catalog.variants.selectImageTitle", "Select image from product media")}
                className={cn(
                  "relative h-10 w-10 rounded border-2 border-dotted border-primary/50 bg-muted/30 flex items-center justify-center overflow-hidden cursor-pointer transition-all hover:border-primary hover:bg-primary/5",
                  mediaUrl && "border-solid border-transparent",
                )}
              >
                {mediaUrl ? (
                  <AppImage src={mediaUrl} alt="" fill sizes="40px" className="object-cover" />
                ) : (
                  <ImageIcon className="h-4 w-4 text-muted-foreground" />
                )}
              </button>
            </div>
            <ImageSelectorModal
              open={pickerOpen}
              onClose={() => setPickerOpen(false)}
              mediaItems={mediaItems}
              selectedId={mediaId}
              onSelect={setMediaId}
            />
          </div>

          <div className="space-y-5 border-b px-4 py-4">
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="variant-price" className="text-sm font-normal">
                  {tSafe("catalog.variants.price", "Price")}
                </Label>
                <CurrencyNumberInput
                  id="variant-price"
                  currencySymbol={currencySymbol}
                  step="0.01"
                  min={0}
                  value={price}
                  onValueChange={setPrice}
                  className="h-9"
                  placeholder="0.00"
                />
              </div>
              <div className="space-y-1.5">
                <Label
                  htmlFor="variant-compare-price"
                  className="text-sm font-normal"
                >
                  {tSafe("catalog.variants.comparePrice", "Compare-at price")}
                </Label>
                <CurrencyNumberInput
                  id="variant-compare-price"
                  currencySymbol={currencySymbol}
                  step="0.01"
                  min={0}
                  value={comparePrice}
                  onValueChange={setComparePrice}
                  className="h-9"
                  placeholder="0.00"
                />
              </div>
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-1.5">
                <Label className="text-sm font-normal">
                  {tSafe("catalog.variants.barcodeStandard", "Barcode standard")}
                </Label>
                <Select value={barcodeFormat} onValueChange={(value) => setBarcodeFormat(value as BarcodeFormatChoice)}>
                  <SelectTrigger className="h-9 w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">{tSafe("catalog.variants.barcodeAuto", "Auto-detect")}</SelectItem>
                    <SelectItem value="ean13">{tSafe("catalog.variants.barcodeEan13", "EAN-13 / GTIN-13")}</SelectItem>
                    <SelectItem value="upca">{tSafe("catalog.variants.barcodeUpca", "UPC-A / GTIN-12")}</SelectItem>
                    <SelectItem value="gtin14">{tSafe("catalog.variants.barcodeGtin14", "GTIN-14")}</SelectItem>
                    <SelectItem value="code128">{tSafe("catalog.variants.barcodeCode128", "Code 128 (internal)")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-sm font-normal">
                  {tSafe("catalog.variants.barcodeSource", "Identifier source")}
                </Label>
                <Select value={barcodeSource} onValueChange={(value) => setBarcodeSource(value as BarcodeSourceChoice)}>
                  <SelectTrigger className="h-9 w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unspecified">{tSafe("catalog.variants.barcodeSourceUnspecified", "Not specified")}</SelectItem>
                    <SelectItem value="manufacturer">{tSafe("catalog.variants.barcodeSourceManufacturer", "Manufacturer assigned")}</SelectItem>
                    <SelectItem value="gs1">{tSafe("catalog.variants.barcodeSourceGs1", "GS1 issued")}</SelectItem>
                    <SelectItem value="internal">{tSafe("catalog.variants.barcodeSourceInternal", "Internal code")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {canViewCost && (
              <div className="flex flex-wrap gap-2">
                <div className="flex h-8 items-center gap-2 rounded-md border px-3 text-sm">
                  <span>{tSafe("catalog.variants.cost", "Cost")}</span>
                  <span className="text-muted-foreground">{currencySymbol}</span>
                  <NumberInput
                    step="0.01"
                    min={0}
                    value={cost}
                    onValueChange={setCost}
                    placeholder="--"
                    aria-label={tSafe("catalog.variants.cost", "Cost")}
                    className="h-7 w-20 border-0 bg-transparent px-0 py-0 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent"
                  />
                </div>
                <div className="flex h-8 items-center gap-2 rounded-md border px-3 text-sm">
                  <span>{tSafe("catalog.variants.profit", "Profit")}</span>
                  <span className="text-muted-foreground">
                    {profit === null
                      ? "--"
                      : `${currencySymbol}${profit.toFixed(2)}`}
                  </span>
                </div>
                <div className="flex h-8 items-center gap-2 rounded-md border px-3 text-sm">
                  <span>{tSafe("catalog.variants.margin", "Margin")}</span>
                  <span className="text-muted-foreground">
                    {margin === null ? "--" : `${margin.toFixed(1)}%`}
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className="space-y-4 border-b px-4 py-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold">
                {tSafe("catalog.variants.inventory", "Inventory")}
              </h3>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleAutoGenerateInventory}
                disabled={!variant}
                className="h-8 gap-2"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {tSafe("catalog.variants.autoGenerate", "Auto-generate")}
              </Button>
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="variant-sku" className="text-sm font-normal">
                  {tSafe("catalog.variants.sku", "SKU (Stock Keeping Unit)")}
                </Label>
                <Input
                  id="variant-sku"
                  value={sku}
                  onChange={(event) => setSku(event.target.value)}
                  maxLength={100}
                  className="h-9"
                />
              </div>
              <div className="space-y-1.5">
                <Label
                  htmlFor="variant-barcode"
                  className="text-sm font-normal"
                >
                  {tSafe("catalog.variants.barcode", "Barcode (ISBN, UPC, GTIN, etc.)")}
                </Label>
                <Input
                  id="variant-barcode"
                  value={barcode}
                  onChange={(event) => setBarcode(event.target.value)}
                  maxLength={80}
                  aria-invalid={duplicateBarcode || undefined}
                  placeholder={tSafe("catalog.variants.barcodePlaceholder", "Scan or type; empty makes one on save")}
                  className="h-9"
                />
                {duplicateBarcode && (
                  <p className="text-xs text-destructive">
                    {tSafe("catalog.variants.duplicateBarcode", "Another variant of this product already uses this barcode.")}
                  </p>
                )}
              </div>
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="variant-reorder-level" className="text-sm font-normal">
                  {tSafe("catalog.variants.reorderLevel", "Reorder level")}
                </Label>
                <NumberInput
                  id="variant-reorder-level"
                  min={0}
                  step="any"
                  value={reorderLevel}
                  onValueChange={setReorderLevel}
                  placeholder="—"
                  className="h-9"
                />
                <p className="text-xs text-muted-foreground">
                  {tSafe("catalog.variants.reorderLevelHelp", "Empty uses the product's reorder level.")}
                </p>
              </div>
              {typeof variant?.stock === "number" && (
                <div className="space-y-1.5">
                  <div className="text-sm">
                    {tSafe("catalog.variants.onHand", "On hand (all branches)")}
                  </div>
                  <div className="flex h-9 items-center rounded-md border bg-muted/40 px-3 text-sm tabular-nums">
                    {formatStock(variant.stock)}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {tSafe("catalog.variants.onHandHelp", "Stock changes through receiving, adjustments and counts.")}
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>

        <DialogFooter className="bg-muted/30 px-4 py-3">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {tSafe("catalog.variants.cancel", "Cancel")}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={handleDone}
            disabled={createVariant && duplicateBarcode}
          >
            {tSafe("catalog.variants.done", "Done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

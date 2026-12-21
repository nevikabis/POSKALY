"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Search } from "@/components/icons/i/search";
import { ScanBarcode } from "@/components/icons/i/scan-barcode";
import { Camera } from "@/components/icons/i/camera";
import { Calculator } from "@/components/icons/i/calculator";
import { Keyboard } from "@/components/icons/i/keyboard";
import { Expand } from "@/components/icons/i/expand";
import { Shrink } from "@/components/icons/i/shrink";
import { SlidersHorizontal } from "@/components/icons/i/sliders-horizontal";
import { X } from "@/components/icons/i/x";
import { Loader2 } from "@/components/icons/i/loader-2";
import { PanelRight } from "@/components/icons/i/panel-right";
import { PanelLeft } from "@/components/icons/i/panel-left";
import { List } from "@/components/icons/i/list";
import { Columns3 } from "@/components/icons/i/columns-3";
import { ChevronDown } from "@/components/icons/i/chevron-down";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useFullscreen } from "@/hooks/use-fullscreen";
import { BarcodeCameraDialog } from "@/components/pos/barcode-camera-dialog";
import { POSCalculatorDialog } from "@/components/pos/pos-calculator-dialog";
import { POSShortcutsDialog } from "@/components/pos/pos-shortcuts-dialog";
import { useHeaderToolsSlot } from "@/components/layout/header-tools-slot";
import type { POSStockStatusFilter } from "@/lib/pos/offline-catalog";
import { isPOSShortcut } from "@/lib/pos/shortcuts";
import type { POSTillLayout } from "@/lib/pos/till-layout";

// i18n-keys: pos.search.layoutBeam, pos.search.layoutBeamHint, pos.search.layoutLane, pos.search.layoutLaneHint, pos.search.layoutCounter, pos.search.layoutCounterHint, pos.search.layoutAisle, pos.search.layoutAisleHint
const LAYOUT_OPTIONS = [
  { value: "beam", icon: PanelRight, label: "layoutBeam", hint: "layoutBeamHint" },
  { value: "lane", icon: PanelLeft, label: "layoutLane", hint: "layoutLaneHint" },
  { value: "counter", icon: List, label: "layoutCounter", hint: "layoutCounterHint" },
  { value: "aisle", icon: Columns3, label: "layoutAisle", hint: "layoutAisleHint" },
] as const satisfies ReadonlyArray<{ value: POSTillLayout; icon: unknown; label: string; hint: string }>;

type POSScanSource = "hardware" | "camera";

/**
 * The stock filter: every product, in stock, or out of stock. At the end of
 * the terminal's categories on a wide screen, in the Filters sheet on a small one.
 * In a narrow strip (a container under 700 px, as the per-row menu's) it is an icon button, so the categories keep the
 * width: its name and the filter it holds are in `aria-label` and `title`, and a dot says a filter is on.
 */
export function POSStockSelect({
  value,
  onChange,
  className,
  contentClassName,
}: {
  value: POSStockStatusFilter;
  onChange: (value: POSStockStatusFilter) => void;
  className?: string;
  contentClassName?: string;
}) {
  const t = useTranslations("pos.search");
  const tf = useFallbackTranslator(useTranslations());
  const words = value === "in_stock" ? t("inStock") : value === "out_of_stock" ? t("outOfStock") : t("allStock");
  // One message for the name and the filter, so each language joins them its own way.
  const named = tf("pos.search.stockNamed", "{name}: {value}", { name: t("stock"), value: words });
  return (
    <Select value={value} onValueChange={(next) => onChange(next as POSStockStatusFilter)}>
      {/* The chevron goes in a narrow strip with the words (the kit's `icon` slot takes the default's place). */}
      <SelectTrigger className={cn("relative", className)} icon={<ChevronDown className="size-4 text-ink-3 @max-[700px]:hidden" />} aria-label={named} title={named} data-stock-select="">
        <SelectValue>
          <span className="@max-[700px]:hidden">{words}</span>
          <SlidersHorizontal aria-hidden className="hidden size-5 @max-[700px]:block" />
        </SelectValue>
        {value === "all" ? null : <span aria-hidden className="absolute end-2.5 top-2.5 hidden size-2.5 rounded-full bg-action @max-[700px]:block" />}
      </SelectTrigger>
      <SelectContent className={contentClassName}>
        <SelectItem value="all">{t("allStock")}</SelectItem>
        <SelectItem value="in_stock">{t("inStock")}</SelectItem>
        <SelectItem value="out_of_stock">{t("outOfStock")}</SelectItem>
      </SelectContent>
    </Select>
  );
}

export type POSScanFeedback = { status: "success" | "error"; code: string; message: string; detail?: string };

interface POSSearchBarProps {
  className?: string;
  /** Rendered after the full-screen button: the register badge, which the workspace owns. */
  leading?: React.ReactNode;
  /** W5-T1: first, on a line over the search: a restaurant till's Tables | Counter switch and its open order (ui-spec 2.2). */
  start?: React.ReactNode;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  scanQuery: string;
  onScanQueryChange: (value: string) => void;
  onScanKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  scanInputRef: React.RefObject<HTMLInputElement | null>;
  isScanResolving: boolean;
  scanQueueLength: number;
  lastScanFeedback: POSScanFeedback | null;
  onOpenCameraScanner: () => void;
  showCameraScanner: boolean;
  onCameraOpenChange: (open: boolean) => void;
  onCameraScan: (code: string, source?: POSScanSource) => void;
  stockStatus: POSStockStatusFilter;
  onStockStatusChange: (value: POSStockStatusFilter) => void;
  layout: POSTillLayout;
  onLayoutChange: (value: POSTillLayout) => void;
}

/**
 * The toolbar above the terminal (main-app's pos-search-bar): search, scan
 * field, camera, calculator, fullscreen, layout (wide screens only: below
 * `lg` the till is one column), stock filter, shortcuts list. "/" focuses
 * search, F8 the scan field, ALT+C the calculator, "?" the shortcuts list
 * (all from lib/pos/shortcuts). Enter in the scan field is the scan
 * field's own; nothing here binds bare Enter.
 */
export function POSSearchBar({
  className,
  leading,
  start,
  searchQuery,
  onSearchChange,
  searchInputRef,
  scanQuery,
  onScanQueryChange,
  onScanKeyDown,
  scanInputRef,
  isScanResolving,
  scanQueueLength,
  lastScanFeedback,
  onOpenCameraScanner,
  showCameraScanner,
  onCameraOpenChange,
  onCameraScan,
  stockStatus,
  onStockStatusChange,
  layout,
  onLayoutChange,
}: POSSearchBarProps) {
  const t = useTranslations("pos.search");
  const tf = useFallbackTranslator(useTranslations());
  const [showCalculatorDialog, setShowCalculatorDialog] = React.useState(false);
  const [showFilterSheet, setShowFilterSheet] = React.useState(false);
  const [showShortcutsDialog, setShowShortcutsDialog] = React.useState(false);
  const { isFullscreen, toggleFullscreen } = useFullscreen();
  const { setToolbarSlot: setHeaderToolbarSlot } = useHeaderToolsSlot();

  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isInEditable = target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.tagName === "SELECT" || target?.isContentEditable;
      const toolOpen = showCameraScanner || showCalculatorDialog || showShortcutsDialog;
      if (isPOSShortcut(event, "calculator") && !toolOpen) {
        event.preventDefault();
        setShowCalculatorDialog(true);
        return;
      }
      if (isPOSShortcut(event, "scan") && !toolOpen) {
        event.preventDefault();
        scanInputRef.current?.focus();
        return;
      }
      if (isPOSShortcut(event, "search") && !isInEditable && !toolOpen) {
        event.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      // "?" is a character, so never while typing, and never over another dialog.
      if (isPOSShortcut(event, "help") && !isInEditable && !toolOpen && !document.querySelector('[role="dialog"], [role="alertdialog"]')) {
        event.preventDefault();
        setShowShortcutsDialog(true);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [scanInputRef, searchInputRef, showCalculatorDialog, showCameraScanner, showShortcutsDialog]);

  const currentLayout = LAYOUT_OPTIONS.find((option) => option.value === layout) ?? LAYOUT_OPTIONS[0];
  const CurrentLayoutIcon = currentLayout.icon;
  const activeFilterCount = stockStatus !== "all" ? 1 : 0;

  return (
    <>
      <div className={cn("shrink-0 rounded-control border border-border/60 bg-card p-2 shadow-sm sm:p-2.5", className)}>
        {/* Its own line over the search row: the counter's tools already fill a 1440 row (resync.md, W4-T3), and the open order's
            title needs the room. */}
        {start ? (
          <div className="mb-2 flex min-w-0 flex-wrap items-center gap-2" data-pos-search-start="">
            {start}
          </div>
        ) : null}
        <div className="flex flex-col gap-2 xl:flex-row xl:items-center">
          <div className="flex min-w-0 flex-col gap-2 lg:flex-row lg:items-center xl:contents">
            <div className="flex min-w-0 items-center gap-2 lg:flex-1 xl:contents">
              <div className="relative min-w-0 flex-1" data-pos-search="">
                <Search className="absolute start-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground/60" />
                <Input
                  ref={searchInputRef}
                  // The short words in the box (a 1024 till leaves it about 120 px); the full ones are its name.
                  placeholder={tf("pos.search.shortPlaceholder", "Search products")}
                  aria-label={t("placeholder")}
                  value={searchQuery}
                  onChange={(e) => onSearchChange(e.target.value)}
                  className="h-11 rounded-xl border border-border/60 bg-card ps-11 pe-11 text-sm placeholder:text-muted-foreground/60 transition-all focus-visible:border-primary/40 focus-visible:ring-2 focus-visible:ring-primary/20 xl:h-10"
                />
                {searchQuery ? (
                  <Button variant="ghost" size="icon" className="absolute end-2 top-1/2 h-7 w-7 -translate-y-1/2 rounded-full hover:bg-muted" onClick={() => onSearchChange("")} aria-label={t("clear")}>
                    <X className="h-3.5 w-3.5" />
                  </Button>
                ) : null}
              </div>
              <Button variant="outline" onClick={() => setShowFilterSheet(true)} aria-label={t("filters")} className="relative h-11 w-11 shrink-0 gap-1.5 rounded-xl p-0 min-[360px]:w-auto min-[360px]:px-3 lg:hidden">
                <SlidersHorizontal className="h-4 w-4" />
                <span className="hidden text-sm font-medium min-[360px]:inline">{t("filters")}</span>
                {activeFilterCount > 0 ? (
                  <span className="ms-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-caption font-semibold text-primary-foreground">{activeFilterCount}</span>
                ) : null}
              </Button>
            </div>
            <div className="flex min-w-0 items-center gap-2 lg:flex-1 xl:contents">
              <div className="relative min-w-0 flex-1 xl:w-65 xl:flex-none">
                <ScanBarcode className="absolute start-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground/60" />
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Input
                      ref={scanInputRef}
                      data-pos-scan-input=""
                      placeholder={t("scanPlaceholder")}
                      value={scanQuery}
                      onChange={(e) => onScanQueryChange(e.target.value)}
                      onKeyDown={onScanKeyDown}
                      className="h-11 rounded-xl border border-border/60 bg-card ps-11 pe-12 font-mono text-sm tracking-[0.12em] placeholder:font-sans placeholder:tracking-normal placeholder:text-muted-foreground/60 transition-all focus-visible:border-primary/40 focus-visible:ring-2 focus-visible:ring-primary/20 lg:pe-14 xl:h-10"
                    />
                  </TooltipTrigger>
                  <TooltipContent>{t("scanTooltip")}</TooltipContent>
                </Tooltip>
                {!scanQuery ? (
                  <>
                    <span className="pointer-events-none absolute end-3 top-1/2 flex -translate-y-1/2 items-center gap-1 lg:hidden" title={isScanResolving ? t("resolving") : t("ready")}>
                      {isScanResolving ? <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-600 dark:text-emerald-400" /> : <span className="h-2 w-2 rounded-full bg-emerald-500" />}
                      {scanQueueLength > 0 ? <span className="rounded-full bg-emerald-500/15 px-1 font-mono text-caption font-medium text-emerald-700 dark:text-emerald-300">+{scanQueueLength}</span> : null}
                      <span className="sr-only">{isScanResolving ? t("resolving") : t("ready")}</span>
                    </span>
                    <span className="pointer-events-none absolute end-3 top-1/2 hidden -translate-y-1/2 rounded-md border bg-background px-2 py-1 text-caption font-medium text-muted-foreground shadow-xs lg:inline-block">F8</span>
                  </>
                ) : (
                  <Button variant="ghost" size="icon" className="absolute end-2 top-1/2 h-7 w-7 -translate-y-1/2 rounded-full hover:bg-muted" onClick={() => onScanQueryChange("")} aria-label={t("clear")}>
                    <X className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="outline" size="icon" className="h-11 w-11 shrink-0 rounded-xl xl:h-10 xl:w-10" onClick={onOpenCameraScanner} aria-label={t("camera")}>
                    <Camera className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t("camera")}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="outline" size="icon" className="h-11 w-11 shrink-0 rounded-xl xl:h-10 xl:w-10" onClick={() => setShowCalculatorDialog(true)} aria-label={t("calculator")}>
                    <Calculator className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t("calculator")}</TooltipContent>
              </Tooltip>
              {/* Only where a mouse or trackpad points: a touch-only till has no keyboard to learn. */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="outline" size="icon" className="hidden h-11 w-11 shrink-0 rounded-xl sm:pointer-fine:inline-flex xl:h-10 xl:w-10" onClick={() => setShowShortcutsDialog(true)} aria-label={t("shortcuts")} aria-keyshortcuts="?">
                    <Keyboard className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t("shortcuts")}</TooltipContent>
              </Tooltip>
              {/* The header's Today's summary, while the till's rail holds the header's tools
                  (components/layout/header-tools-slot.tsx), drawn as this bar's outline buttons. */}
              <span
                ref={setHeaderToolbarSlot}
                className="contents [&_[data-slot=button]]:h-11 [&_[data-slot=button]]:w-11 [&_[data-slot=button]]:shrink-0 [&_[data-slot=button]]:rounded-xl [&_[data-slot=button]]:border [&_[data-slot=button]]:bg-background [&_[data-slot=button]]:shadow-xs xl:[&_[data-slot=button]]:h-10 xl:[&_[data-slot=button]]:w-10 [&_svg]:size-4"
              />
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="outline" size="icon" className="hidden h-11 w-11 shrink-0 rounded-xl sm:inline-flex xl:h-10 xl:w-10" onClick={() => void toggleFullscreen()} aria-label={isFullscreen ? t("exitFullscreen") : t("fullscreen")}>
                    {/* Arrows out to the corners, in to leave: read at a glance, unlike a frame beside the scan icons. */}
                    {isFullscreen ? <Shrink className="h-4 w-4" /> : <Expand className="h-4 w-4" />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{isFullscreen ? t("exitFullscreen") : t("fullscreen")}</TooltipContent>
              </Tooltip>
              {leading}
              {/* Four layouts outgrew a row of buttons: one menu, the current layout on its trigger. */}
              <DropdownMenu>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild>
                      <Button variant="outline" className="hidden h-11 shrink-0 gap-1.5 rounded-xl px-3 text-xs font-medium lg:inline-flex xl:h-10" aria-label={`${t("layout")}: ${t(currentLayout.label)}`}>
                        <CurrentLayoutIcon className="h-4 w-4 text-primary" />
                        <span className="hidden 2xl:inline">{t(currentLayout.label)}</span>
                        <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                      </Button>
                    </DropdownMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent>{t(currentLayout.hint)}</TooltipContent>
                </Tooltip>
                <DropdownMenuContent align="end" className="w-64 rounded-xl">
                  <DropdownMenuLabel className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{t("layout")}</DropdownMenuLabel>
                  <DropdownMenuRadioGroup value={layout} onValueChange={(value) => onLayoutChange(value as POSTillLayout)}>
                    {LAYOUT_OPTIONS.map((option) => {
                      const Icon = option.icon;
                      return (
                        <DropdownMenuRadioItem key={option.value} value={option.value} className="items-start gap-2.5 rounded-lg py-2">
                          <Icon className={cn("mt-0.5 h-4 w-4", layout === option.value ? "text-primary" : "text-muted-foreground")} />
                          <span className="flex min-w-0 flex-col">
                            <span className="font-medium">{t(option.label)}</span>
                            <span className="text-xs text-muted-foreground">{t(option.hint)}</span>
                          </span>
                        </DropdownMenuRadioItem>
                      );
                    })}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
          <div className="hidden items-center gap-2 lg:flex xl:contents">
            <div className="flex h-11 shrink-0 items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 text-xs font-medium text-emerald-700 dark:text-emerald-300 xl:h-10">
              {isScanResolving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ScanBarcode className="h-3.5 w-3.5" />}
              <span>{isScanResolving ? t("resolving") : t("ready")}</span>
              {scanQueueLength > 0 ? <span className="rounded-full bg-status-success/20 px-1.5 py-0.5 font-mono">+{scanQueueLength}</span> : null}
            </div>
            {/* The stock filter sits at the end of the terminal's categories on a wide screen. */}
          </div>
        </div>
        {lastScanFeedback ? (
          <div
            className={cn(
              "mt-2 inline-flex h-8 max-w-full items-center gap-2 rounded-full border px-3 text-xs font-medium",
              lastScanFeedback.status === "success" ? "border-primary/25 bg-primary/10 text-primary" : "border-destructive/30 bg-destructive/10 text-destructive",
            )}
          >
            <span className="truncate">
              {lastScanFeedback.status === "success" ? t("lastScanned") : t("scanIssue")}: {lastScanFeedback.message}
            </span>
            <span className="shrink-0 font-mono opacity-70">{lastScanFeedback.code}</span>
          </div>
        ) : null}
      </div>

      <Sheet open={showFilterSheet} onOpenChange={setShowFilterSheet}>
        <SheetContent side="bottom" className="max-h-[85dvh] gap-0 rounded-t-2xl lg:hidden">
          <SheetHeader>
            <SheetTitle>{t("filters")}</SheetTitle>
            <SheetDescription>{t("filtersDescription")}</SheetDescription>
          </SheetHeader>
          <div className="space-y-4 overflow-y-auto px-4 pb-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">{t("stock")}</label>
              <POSStockSelect value={stockStatus} onChange={onStockStatusChange} className="h-12 w-full rounded-xl text-base" contentClassName="z-100" />
            </div>
          </div>
          <SheetFooter className="flex-row gap-2 pb-[max(env(safe-area-inset-bottom),1rem)]">
            <Button variant="outline" className="h-12 flex-1 rounded-xl text-base" onClick={() => onStockStatusChange("all")} disabled={activeFilterCount === 0}>
              {t("reset")}
            </Button>
            <Button variant="strong" className="h-12 flex-1 rounded-xl text-base" onClick={() => setShowFilterSheet(false)}>
              {t("showResults")}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
      <BarcodeCameraDialog open={showCameraScanner} onOpenChange={onCameraOpenChange} onScan={onCameraScan} isResolving={isScanResolving} />
      <POSCalculatorDialog open={showCalculatorDialog} onOpenChange={setShowCalculatorDialog} />
      <POSShortcutsDialog open={showShortcutsDialog} onOpenChange={setShowShortcutsDialog} />
    </>
  );
}

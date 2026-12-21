"use client";

import { useCallback, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Archive } from "@/components/icons/i/archive";
import { Barcode } from "@/components/icons/i/barcode";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { ChevronsUpDown } from "@/components/icons/i/chevrons-up-down";
import { ConciergeBell } from "@/components/icons/i/concierge-bell";
import { CircleDot } from "@/components/icons/i/circle-dot";
import { Download } from "@/components/icons/i/download";
import { FileDown } from "@/components/icons/i/file-down";
import { Gift } from "@/components/icons/i/gift";
import { Layers } from "@/components/icons/i/layers";
import { Package } from "@/components/icons/i/package";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { SquarePen } from "@/components/icons/i/square-pen";
import { Trash2 } from "@/components/icons/i/trash-2";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { Upload } from "@/components/icons/i/upload";
import { cn } from "@/lib/utils";
import { categoryToneFor } from "@/components/ui/avatar";
import { StatusBadge } from "@/components/common/status-badge";
import {
  DataTable,
  ProductCell,
  type DataTableAction,
  type DataTableBulkAction,
  type DataTableColumn,
  type DataTableFilter,
  type DataTableTab,
} from "@/components/ui/data-table";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { periodPickerConfig } from "@/components/common/period-picker-config";
import { BarcodeLabelStudio } from "@/components/barcode/barcode-label-studio";
import { SerialHistoryPanel } from "@/components/inventory/serials/serial-history-panel";
import { ProductImportDialog, downloadProductImportSample } from "@/components/products/product-import-dialog";
import { ProductQuickEditDialog } from "@/components/products/product-quick-edit-dialog";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useCurrency } from "@/providers/currency-provider";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { ProductListRow } from "@/lib/products/product-service";
import { DOSAGE_FORMS, STORAGE_CONDITIONS } from "@/lib/pharmacy/medicine-view";
import { PartConditionBadge } from "@/components/auto-parts/part-condition";
import { PART_CONDITIONS } from "@/lib/specs/spec-templates";
import { VISCOSITY_CHOICES } from "@/lib/products/product-profile-facts";
import type { LabelItem } from "@/lib/products/product-labels";
import type { LucideIcon } from "@/components/icons/types";

/** B12: the icon on a picture-less product's tile, by what it is; the tile's colour is its category's. */
const KIND_TILE_ICON: Partial<Record<ProductListRow["kind"], LucideIcon>> = {
  stock: Package,
  service: ConciergeBell,
  gift_card: Gift,
  combo: Layers,
  digital: Download,
};

/** Columns that give way below 1440: past that the name column would shrink under 280 or the table would scroll behind an arrow. */
const FROM_WIDE = "hidden min-[1440px]:table-cell";

interface ProductsDataTableProps {
  locale: string;
  /** Rows for the current query string, fetched by the page. */
  data: ProductListRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  categories: Array<{ _id: string; path: string[] }>;
  brands: Array<{ _id: string; name: string }>;
  can: { create: boolean; edit: boolean; delete: boolean; import: boolean; viewCost: boolean; serials?: boolean };
  /** Server time, so the period picker's presets match the server's. */
  now: string;
  /** Posmic D-836: a pharmacy's list filters by prescription, dosage form and storage. */
  medicines?: boolean;
  /** Posmic D-835: an electronics shop's list shows each device's RAM, storage and warranty, and filters by RAM, storage and network. */
  devices?: boolean;
  /**
   * Posmic D-835: an auto parts shop's list shows each part's condition and specification line, and filters by condition and
   * viscosity (`autoparts.vehicles`). Absent: read from the rows, which carry `part` only in an auto parts shop.
   */
  parts?: boolean;
}

const RAM_CHOICES = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 64];
const STORAGE_CHOICES = [16, 32, 64, 128, 256, 512, 1024, 2048];
const NETWORK_CHOICES = ["2G", "3G", "4G", "5G"];
const gbText = (gb: number) => (gb >= 1024 && gb % 1024 === 0 ? `${gb / 1024} TB` : `${gb} GB`);

const FILTER_IDS = ["categoryId", "brandId", "kind", "stock", "date", "prescription", "dosageForm", "medicineStorage", "ramGb", "storageGb", "network", "partCondition", "viscosity"];
const PRODUCTS_IMPORT_ENDPOINT = "/api/products/import-export";

/**
 * The product list: main-app's products data table on this product model. URL
 * driven (the page reads the same query string the export does); tabs by
 * status (archived only on its own tab); filters for category (with its
 * subcategories), brand, kind, stock and the period created; bulk status,
 * labels and delete; a quick edit per row. The stock column reads the
 * product's policy flags — an untracked product shows no number to compare.
 */
export function ProductsDataTable({ locale, data, pagination, categories, brands, can, now, medicines = false, devices = false, parts: partsShop }: ProductsDataTableProps) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const { confirm } = useConfirmation();
  const { formatPrice } = useCurrency();
  const [selected, setSelected] = useState<ProductListRow[]>([]);
  const [importOpen, setImportOpen] = useState(false);
  const [quickEditId, setQuickEditId] = useState<string | null>(null);
  const [labelItems, setLabelItems] = useState<LabelItem[] | null>(null);

  const list = useListNavigation<ProductListRow>({ items: data, pagination, filterIds: FILTER_IDS, defaultPageSize: 20 });
  // An empty page under a part filter keeps the filters, so they can be cleared.
  const parts = partsShop ?? (data.some((row) => row.part !== undefined) || [list.filters.partCondition, list.filters.viscosity].some((value) => value && value !== "all"));

  const kindLabel = useCallback(
    (kind: ProductListRow["kind"]) =>
      kind === "service"
        ? tSafe("catalog.productForm.kindService", "Service")
        : kind === "gift_card"
          ? tSafe("catalog.productForm.kindGiftCard", "Gift card")
          : kind === "combo"
            ? tSafe("catalog.productForm.kindCombo", "Combo")
            : tSafe("catalog.productForm.kindStock", "Goods"),
    [tSafe],
  );

  // docs/COMBO_PLAN.md §4.7: a combo's stock is what its items allow, and what is wrong with it is said on its row.
  const comboWarningText = useCallback(
    (warning: NonNullable<ProductListRow["combo"]>["warnings"][number]) =>
      warning === "part_not_sold"
        ? tSafe("catalog.combo.warnPartNotSold", "An item is archived or a draft: the combo cannot be sold")
        : warning === "price_above_parts"
          ? tSafe("catalog.combo.warnPriceAboveParts", "Price above its items bought separately: it sells at their total")
          : tSafe("catalog.combo.warnLoss", "Sells below what its items cost"),
    [tSafe],
  );

  const statusMap = useMemo(
    () => ({
      active: { label: t("admin.productForm.status.active") },
      draft: { label: t("admin.productForm.status.draft") },
      archived: { label: tSafe("catalog.products.status.archived", "Archived") },
    }),
    [t, tSafe],
  );

  // A phone's row has no status column: a draft or an archived product says so after its stock (an active one says nothing).
  const draftOnPhone = useCallback(
    (row: ProductListRow) => (row.status === "active" ? null : <span className="hidden max-sm:inline">{` · ${statusMap[row.status]?.label ?? row.status}`}</span>),
    [statusMap],
  );

  const priceText = useCallback(
    (row: ProductListRow) =>
      row.priceRange && row.priceRange.min !== row.priceRange.max
        ? `${formatPrice(row.priceRange.min)} – ${formatPrice(row.priceRange.max)}`
        : formatPrice(row.price),
    [formatPrice],
  );

  const deleteRows = useCallback(
    async (rows: ProductListRow[]) => {
      const single = rows.length === 1;
      const confirmed = await confirm({
        title: single ? t("admin.productsDataTable.dialogs.deleteSingle.title") : t("admin.productsDataTable.dialogs.deleteBulk.title"),
        description: single
          ? t("admin.productsDataTable.dialogs.deleteSingle.description", { name: rows[0]!.name })
          : t("admin.productsDataTable.dialogs.deleteBulk.description", { count: rows.length }),
        confirmText: t("admin.productsDataTable.dialogs.deleteSingle.confirm"),
        cancelText: t("admin.productsDataTable.dialogs.deleteSingle.cancel"),
        variant: "destructive",
      });
      if (!confirmed) return;
      try {
        const result = await apiClient.post<{ deleted: string[]; refused: Array<{ id: string; message: string; reason?: string }> }>(
          "/api/products/bulk",
          { action: "delete", ids: rows.map((row) => row._id) },
        );
        if (result.deleted.length > 0) {
          toast.success(tSafe("catalog.products.deleted", "{count} deleted", { count: result.deleted.length }));
        }
        // History: archiving is the way out. Stock on hand: an archive is refused
        // too, so the server's own message (bring it to zero first) is what to show.
        const withHistory = result.refused.filter((entry) => entry.reason === "HISTORY");
        const otherwise = result.refused.filter((entry) => entry.reason !== "HISTORY");
        if (withHistory.length > 0) {
          toast.error(
            tSafe("catalog.products.deleteRefused", "{count} kept: {reason} Archive them instead.", {
              count: withHistory.length,
              reason: withHistory[0]!.message,
            }),
          );
        }
        if (otherwise.length > 0) {
          toast.error(t("admin.productsDataTable.toasts.deleteBulkError"), { description: otherwise[0]!.message });
        }
        setSelected([]);
        list.refetch();
      } catch (error) {
        toast.error(describeApiError(error, t("admin.productsDataTable.toasts.deleteBulkError")));
      }
    },
    [confirm, list, t, tSafe],
  );

  const setStatus = useCallback(
    async (rows: ProductListRow[], status: ProductListRow["status"]) => {
      try {
        const { moved, refused = [] } = await apiClient.post<{ moved: number; refused?: Array<{ id: string; message: string }> }>(
          "/api/products/bulk",
          { action: "status", ids: rows.map((row) => row._id), status },
        );
        if (moved > 0 || refused.length === 0) {
          toast.success(t("admin.productsDataTable.toasts.updateSuccess", { count: moved }));
        }
        // An archive with stock on hand (or on a transfer in transit) stays where it was.
        if (refused.length > 0) {
          toast.error(t("admin.productsDataTable.toasts.updateError", { count: refused.length }), { description: refused[0]!.message });
        }
        setSelected([]);
        list.refetch();
      } catch (error) {
        toast.error(describeApiError(error, t("admin.productsDataTable.toasts.updateError", { count: rows.length })));
      }
    },
    [list, t],
  );

  const openLabels = useCallback(
    async (rows: ProductListRow[]) => {
      try {
        const { items } = await apiClient.get<{ items: LabelItem[] }>("/api/products/labels", {
          query: { ids: rows.map((row) => row._id).join(",") },
        });
        if (items.length === 0) {
          toast.error(tSafe("catalog.labels.noneSelected", "None of these products has a barcode yet"));
          return;
        }
        setLabelItems(items);
      } catch (error) {
        toast.error(describeApiError(error, tSafe("catalog.labels.loadFailed", "Labels could not be prepared")));
      }
    },
    [tSafe],
  );

  const exportProducts = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (list.search) params.set("search", list.search);
      if (list.activeTab && list.activeTab !== "all") params.set("status", list.activeTab);
      for (const id of FILTER_IDS) {
        const value = list.filters[id];
        if (value && value !== "all") params.set(id, value);
      }
      const response = await fetch(`${PRODUCTS_IMPORT_ENDPOINT}?${params.toString()}`);
      if (!response.ok) throw new Error("Export failed");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `products-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast.success(tSafe("catalog.products.exported", "Products exported"));
    } catch {
      toast.error(tSafe("catalog.products.exportFailed", "Products could not be exported"));
    }
  }, [list.activeTab, list.filters, list.search, tSafe]);

  const columns = useMemo<DataTableColumn<ProductListRow>[]>(
    () => [
      {
        id: "product",
        header: t("admin.productsDataTable.columns.product"),
        cell: (row) => (
          <div className="min-w-0 text-sm">
            <ProductCell
              image={row.image}
              category={row.category?.name}
              tileIcon={KIND_TILE_ICON[row.kind] ?? Package}
              title={row.name}
              subtitle={row.sku || row.barcode || undefined}
              href={can.edit ? `/${locale}/products/${row._id}/edit` : undefined}
              hoverStyle="blueUnderline"
            />
          </div>
        ),
        // The one column that gives way: it takes what the others leave and cuts a long name, so nothing else scrolls behind an arrow.
        className: "w-full min-w-[17.5rem] max-w-0",
        // A phone gives the name the whole first line (two lines for a long one); the stock and the price stand under it.
        phone: "title",
        phoneWide: true,
      },
      {
        id: "category",
        header: t("admin.productsDataTable.columns.category"),
        cell: (row) =>
          row.category?.name ? (
            // The category's own colour, the one its products' tiles wear (AT1's tags).
            <span className={cn("inline-block max-w-[7.25rem] truncate rounded-badge px-1.5 py-0.5 align-middle text-caption", categoryToneFor(row.category.name).className)} title={row.category.name}>
              {row.category.name}
            </span>
          ) : (
            <span className="text-sm text-ink-3">{t("admin.productsDataTable.columns.uncategorized")}</span>
          ),
        // The table's own width decides, not the screen's: with the side panel open, the lesser column waits for a wider table (no sideways scroll).
        className: "hidden w-[140px] max-w-[140px] @3xl:table-cell",
      },
      ...(devices
        ? ([
            {
              id: "device",
              header: tSafe("electronics.list.device", "Device"),
              hideWhenEmpty: (row) => !row.brand && !row.device?.ramGb && !row.device?.storageGb && !row.device?.warrantyMonths,
              cell: (row) => {
                const specs = [row.device?.ramGb ? tSafe("electronics.list.ram", "{size} RAM", { size: gbText(row.device.ramGb) }) : null, row.device?.storageGb ? gbText(row.device.storageGb) : null].filter(Boolean).join(" · ");
                return (
                  <div className="min-w-0 text-sm" data-product-device="">
                    <span className="block truncate text-ink">{[row.brand?.name, specs].filter(Boolean).join(" · ") || "—"}</span>
                    {row.device?.warrantyMonths ? <span className="block text-caption text-ink-3">{tSafe("electronics.list.warranty", "{months} months warranty", { months: row.device.warrantyMonths })}</span> : null}
                  </div>
                );
              },
              className: "hidden w-[180px] max-w-[180px] @3xl:table-cell",
            },
          ] satisfies DataTableColumn<ProductListRow>[])
        : []),
      ...(parts
        ? ([
            {
              id: "part",
              header: tSafe("autoParts.list.part", "Part"),
              hideWhenEmpty: (row) => !row.part?.condition && !row.part?.line,
              cell: (row) => (
                <div className="flex min-w-0 flex-col items-start gap-0.5 text-sm" data-product-part="">
                  <PartConditionBadge condition={row.part?.condition} />
                  {row.part?.line ? <span className="block max-w-full truncate text-caption text-ink-3">{row.part.line}</span> : null}
                  {!row.part?.condition && !row.part?.line ? <span className="text-ink-3">—</span> : null}
                </div>
              ),
              className: "hidden w-[180px] max-w-[180px] @3xl:table-cell",
            },
          ] satisfies DataTableColumn<ProductListRow>[])
        : []),
      {
        id: "kind",
        header: tSafe("catalog.productForm.kind", "Kind"),
        // Goods are most of a shop: the kind says something only when a service, a gift card or a combo is on the page.
        hideWhenEmpty: (row) => row.kind === "stock",
        cell: (row) => <span className="text-sm text-ink-2">{kindLabel(row.kind)}</span>,
        className: "w-[100px]",
      },
      {
        id: "stock",
        header: t("admin.productsDataTable.columns.inventory"),
        sortable: true,
        cell: (row) =>
          row.combo ? (
            <div className="space-y-1">
              <span className="block text-sm font-medium tabular-nums">
                {row.combo.canMake === null
                  ? tSafe("catalog.combo.noLimit", "No stock limit")
                  : tSafe("catalog.combo.canMake", "{count} can be made", { count: row.combo.canMake })}
                {draftOnPhone(row)}
              </span>
              {row.combo.warnings.map((warning) => (
                <span key={warning} className="flex items-start gap-1 text-caption text-status-warning-ink max-sm:hidden">
                  <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0" />
                  {comboWarningText(warning)}
                </span>
              ))}
            </div>
          ) : row.tracksStock ? (
            <span className="text-sm font-medium tabular-nums">
              {row.stock}
              {row.unit ? <span className="ms-1 text-caption text-ink-3">{row.unit.symbol}</span> : null}
              {draftOnPhone(row)}
            </span>
          ) : (
            <span className="text-sm text-ink-3">
              {tSafe("catalog.products.notTracked", "Not tracked")}
              {draftOnPhone(row)}
            </span>
          ),
        className: "w-[160px]",
        phone: "sub",
      },
      {
        id: "price",
        header: t("admin.productsDataTable.columns.price"),
        sortable: true,
        cell: (row) => <span className="text-sm font-semibold tabular-nums">{priceText(row)}</span>,
        className: "w-[130px]",
        role: "money",
        phone: "endSub",
      },
      ...(can.viewCost
        ? [
            {
              id: "cost",
              header: t("admin.productForm.fields.cost"),
              cell: (row: ProductListRow) => (
                <span className="text-sm text-muted-foreground">{typeof row.cost === "number" ? formatPrice(row.cost) : "--"}</span>
              ),
              className: `w-[110px] ${FROM_WIDE}`,
            },
          ]
        : []),
      // B4: the status is the column people scan, so it is the last one, with the money just before it.
      {
        id: "status",
        header: t("admin.productsDataTable.columns.status"),
        cell: (row) => <StatusBadge domain="product" state={row.status} look="cell" label={statusMap[row.status]?.label} />,
        className: "w-[100px]",
        role: "status",
      },
    ],
    [can.edit, can.viewCost, comboWarningText, devices, parts, draftOnPhone, formatPrice, kindLabel, locale, priceText, statusMap, t, tSafe],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "all", label: t("admin.productsDataTable.tabs.all") },
      { id: "active", label: t("admin.productsDataTable.tabs.active") },
      { id: "draft", label: t("admin.productsDataTable.tabs.draft") },
      { id: "archived", label: t("admin.productsDataTable.tabs.archived") },
    ],
    [t],
  );

  const datePicker = useMemo(() => periodPickerConfig(tSafe, locale, new Date(now)), [locale, now, tSafe]);

  const filters = useMemo<DataTableFilter[]>(
    () => [
      {
        id: "categoryId",
        label: t("admin.productForm.fields.category"),
        type: "select",
        options: [
          { label: tSafe("catalog.products.allCategories", "All categories"), value: "all" },
          ...categories.map((category) => ({ label: category.path.join(" › "), value: category._id })),
        ],
      },
      {
        id: "brandId",
        label: t("admin.productForm.fields.brand"),
        type: "select",
        options: [
          { label: tSafe("catalog.products.allBrands", "All brands"), value: "all" },
          ...brands.map((brand) => ({ label: brand.name, value: brand._id })),
        ],
      },
      {
        id: "kind",
        label: tSafe("catalog.productForm.kind", "Kind"),
        type: "select",
        options: [
          { label: tSafe("catalog.products.allKinds", "All kinds"), value: "all" },
          { label: kindLabel("stock"), value: "stock" },
          { label: kindLabel("service"), value: "service" },
          { label: kindLabel("gift_card"), value: "gift_card" },
          { label: kindLabel("combo"), value: "combo" },
        ],
      },
      {
        id: "stock",
        label: t("admin.productsDataTable.columns.inventory"),
        type: "select",
        options: [
          { label: tSafe("catalog.products.anyStock", "Any stock"), value: "all" },
          { label: tSafe("catalog.products.inStock", "In stock"), value: "in" },
          { label: tSafe("catalog.products.outOfStock", "Out of stock"), value: "out" },
        ],
      },
      {
        id: "date",
        label: tSafe("catalog.products.created", "Created"),
        type: "date",
        date: { locale, ...datePicker, maxDate: new Date(now) },
      },
      ...(medicines
        ? ([
            {
              id: "prescription",
              label: tSafe("pharmacy.marks.prescriptionRequired", "Prescription only (Rx)"),
              type: "select",
              options: [
                { label: tSafe("catalog.products.anyPrescription", "Any"), value: "all" },
                { label: tSafe("common.yes", "Yes"), value: "yes" },
                { label: tSafe("common.no", "No"), value: "no" },
              ],
            },
            {
              id: "dosageForm",
              label: tSafe("pharmacy.medicine.dosageForm", "Dosage form"),
              type: "select",
              options: [{ label: tSafe("catalog.products.anyForm", "Any form"), value: "all" }, ...DOSAGE_FORMS.map((form) => ({ label: tSafe(`pharmacy.medicine.forms.${form}`, form), value: form }))],
            },
            {
              id: "medicineStorage",
              label: tSafe("pharmacy.storage.label", "Storage"),
              type: "select",
              options: [{ label: tSafe("catalog.products.anyStorage", "Any storage"), value: "all" }, ...STORAGE_CONDITIONS.map((storage) => ({ label: tSafe(`pharmacy.storage.${storage}`, storage), value: storage }))],
            },
          ] satisfies DataTableFilter[])
        : []),
      ...(devices
        ? ([
            {
              id: "ramGb",
              label: tSafe("electronics.list.ramFilter", "RAM"),
              type: "select",
              options: [{ label: tSafe("electronics.list.anyRam", "Any RAM"), value: "all" }, ...RAM_CHOICES.map((gb) => ({ label: gbText(gb), value: String(gb) }))],
            },
            {
              id: "storageGb",
              label: tSafe("electronics.list.storageFilter", "Storage"),
              type: "select",
              options: [{ label: tSafe("electronics.list.anyStorage", "Any storage"), value: "all" }, ...STORAGE_CHOICES.map((gb) => ({ label: gbText(gb), value: String(gb) }))],
            },
            {
              id: "network",
              label: tSafe("electronics.list.networkFilter", "Network"),
              type: "select",
              options: [{ label: tSafe("electronics.list.anyNetwork", "Any network"), value: "all" }, ...NETWORK_CHOICES.map((network) => ({ label: network, value: network }))],
            },
          ] satisfies DataTableFilter[])
        : []),
      ...(parts
        ? ([
            {
              id: "partCondition",
              label: tSafe("autoParts.condition.filter", "Condition"),
              type: "select",
              options: [{ label: tSafe("autoParts.condition.any", "Any condition"), value: "all" }, ...PART_CONDITIONS.map((condition) => ({ label: tSafe(`autoParts.condition.${condition}`, condition), value: condition }))],
            },
            {
              id: "viscosity",
              label: tSafe("autoParts.list.viscosityFilter", "Viscosity"),
              type: "select",
              options: [{ label: tSafe("autoParts.list.anyViscosity", "Any viscosity"), value: "all" }, ...VISCOSITY_CHOICES.map((viscosity) => ({ label: viscosity, value: viscosity }))],
            },
          ] satisfies DataTableFilter[])
        : []),
    ],
    [brands, categories, datePicker, devices, parts, kindLabel, locale, medicines, now, t, tSafe],
  );

  const header = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: t("admin.productsDataTable.title"),
        addAction: can.create
          ? {
              id: "add",
              label: t("admin.productsDataTable.actions.addProduct"),
              href: `/${locale}/products/new`,
              icon: <Plus className="h-4 w-4" />,
              variant: "default",
            }
          : undefined,
        importExportAction: can.import
          ? {
              id: "import-export",
              label: t("admin.productsDataTable.actions.importExport"),
              icon: <ChevronsUpDown className="h-4 w-4" />,
              variant: "outline",
              items: [
                { id: "toolbar-export", label: t("admin.productsDataTable.actions.export"), icon: <Download className="h-4 w-4" />, onClick: () => void exportProducts() },
                { id: "toolbar-import", label: t("admin.productsDataTable.actions.import"), icon: <Upload className="h-4 w-4" />, onClick: () => setImportOpen(true) },
                {
                  id: "toolbar-import-sample",
                  label: t("admin.productsDataTable.actions.downloadSample"),
                  icon: <FileDown className="h-4 w-4" />,
                  onClick: () =>
                    void downloadProductImportSample(PRODUCTS_IMPORT_ENDPOINT).catch(() =>
                      toast.error(t("admin.productsDataTable.importDialog.sampleFailed")),
                    ),
                },
              ],
            }
          : {
              id: "export",
              label: t("admin.productsDataTable.actions.export"),
              icon: <Download className="h-4 w-4" />,
              variant: "outline",
              onClick: () => void exportProducts(),
            },
      }),
    [can.create, can.import, exportProducts, locale, t],
  );

  const bulkActions = useMemo<DataTableBulkAction<ProductListRow>[]>(
    () => [
      { id: "labels", label: tSafe("catalog.labels.print", "Print labels"), icon: <Barcode className="h-4 w-4" />, variant: "outline", onClick: (rows) => void openLabels(rows) },
      ...(can.edit
        ? [
            { id: "set-active", label: t("admin.productsDataTable.bulkActions.setActive"), icon: <CheckCircle2 className="h-4 w-4" />, variant: "outline" as const, onClick: (rows: ProductListRow[]) => void setStatus(rows, "active") },
            { id: "set-draft", label: t("admin.productsDataTable.bulkActions.setDraft"), icon: <CircleDot className="h-4 w-4" />, variant: "outline" as const, onClick: (rows: ProductListRow[]) => void setStatus(rows, "draft") },
            { id: "set-archived", label: t("admin.productsDataTable.bulkActions.setArchived"), icon: <Archive className="h-4 w-4" />, variant: "outline" as const, onClick: (rows: ProductListRow[]) => void setStatus(rows, "archived") },
          ]
        : []),
      ...(can.delete
        ? [{ id: "delete", label: t("admin.productsDataTable.bulkActions.delete"), icon: <Trash2 className="h-4 w-4" />, variant: "destructive" as const, onClick: (rows: ProductListRow[]) => void deleteRows(rows) }]
        : []),
    ],
    [can.delete, can.edit, deleteRows, openLabels, setStatus, t, tSafe],
  );

  const rowActions = useCallback(
    (row: ProductListRow): DataTableAction[] => [
      ...(can.edit
        ? [
            // The row opens the product itself (rowHref) and so does its name: Edit, quick edit, labels and delete wait in the ⋯ menu.
            { id: "edit", label: t("admin.productsDataTable.rowActions.edit"), icon: <Pencil className="h-4 w-4" />, href: `/${locale}/products/${row._id}/edit` },
            { id: "quick", label: tSafe("catalog.quickEdit.title", "Quick edit"), icon: <SquarePen className="h-4 w-4" />, onClick: () => setQuickEditId(row._id) },
          ]
        : []),
      { id: "labels", label: tSafe("catalog.labels.print", "Print labels"), icon: <Barcode className="h-4 w-4" />, onClick: () => void openLabels([row]) },
      ...(can.delete
        ? [{ id: "delete", label: t("admin.productsDataTable.rowActions.delete"), icon: <Trash2 className="h-4 w-4" />, variant: "destructive" as const, onClick: () => void deleteRows([row]) }]
        : []),
    ],
    [can.delete, can.edit, deleteRows, locale, openLabels, t, tSafe],
  );

  return (
    <>
      {can.import ? (
        <ProductImportDialog
          open={importOpen}
          onOpenChange={setImportOpen}
          endpoint={PRODUCTS_IMPORT_ENDPOINT}
          medicines={medicines}
          devices={devices}
          parts={parts}
          onImported={() => {
            list.handlePageChange(1);
            list.refetch();
          }}
        />
      ) : null}
      <ProductQuickEditDialog
        productId={quickEditId}
        canViewCost={can.viewCost}
        onOpenChange={(open) => !open && setQuickEditId(null)}
        onSaved={list.refetch}
      />
      {labelItems ? <BarcodeLabelStudio open onOpenChange={(open) => !open && setLabelItems(null)} items={labelItems} /> : null}
      {/* CRM 2 P37: a serial (IMEI) typed in the search shows that unit's history above the list. */}
      {can.serials ? <SerialHistoryPanel query={list.search} /> : null}
      <DataTable
        data={list.items}
        columns={columns}
        keyField="_id"
        className="@container"
        isLoading={list.isLoading}
        loadingMode="rows"
        title={header.title}
        tabs={tabs}
        activeTab={list.activeTab}
        onTabChange={list.handleTabChange}
        actions={header.actions}
        selectable
        selectedItems={selected}
        onSelectionChange={setSelected}
        bulkActions={bulkActions}
        searchable
        searchPlaceholder={tSafe("catalog.products.searchPlaceholder", "Search name, SKU or barcode")}
        searchValue={list.search}
        onSearchChange={list.handleSearchChange}
        filters={filters}
        filterValues={list.filters}
        onFilterChange={list.handleFilterChange}
        toolbarActions={header.toolbarActions}
        toolbarLayout={header.toolbarLayout}
        tabsVariant={header.tabsVariant}
        filtersVariant={header.filtersVariant}
        appearance={header.appearance}
        stackedTopControls={header.stackedTopControls}
        showToolbarSortButton={header.showToolbarSortButton}
        sortColumn={list.sortBy}
        sortDirection={list.sortOrder}
        onSortChange={list.handleSortChange}
        pagination={list.pagination}
        onPageChange={list.handlePageChange}
        onPageSizeChange={list.handlePageSizeChange}
        rowActions={rowActions}
        rowActionsHeader={t("admin.productsDataTable.rowActionsHeader")}
        rowHref={can.edit ? (row) => `/products/${row._id}/edit` : undefined}
        emptyMessage={t("admin.productsDataTable.empty")}
      />
    </>
  );
}

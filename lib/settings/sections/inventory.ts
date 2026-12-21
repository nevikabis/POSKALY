import { isRecord } from "@/lib/utils";
import { addProblem, has, readBoolean, requireBoolean, type SectionProblems } from "./shared";

/**
 * Settings → Inventory: what the stock ledger and the inventory screens
 * ask the business to decide.
 *
 * - `negativeStock` (D-E8): the back office refuses a movement that would take
 *   a level below zero. `allow` lets every back-office movement do it (a
 *   goods receipt entered a day late, a transfer shipped before the count was
 *   corrected); the level shows negative until a receipt or a count fixes it.
 *   The till has its own switch (Settings → POS, `oversellPolicy`) and a
 *   product its own flag (`allowNegative`); neither is read here.
 * - `lowStockThreshold`: the reorder point of a product that names none of its
 *   own (a branch's level, then the variant, then the product come first).
 * - `adjustmentApproval` / `countApproval`: an adjustment or a finished count
 *   made by someone without `inventory.approve` waits for someone who has it.
 * - `separateApprover` (G6, off unless the business turns it on): the person
 *   who raised an adjustment or finished a count never approves it, even with
 *   `inventory.approve` — theirs waits for another approver; a count waiting
 *   for approval is cancelled only by an approver; and opening stock, which
 *   no one approves, is imported only by someone who may approve.
 *
 * Client-safe: the screens, the API and the ledger read the same shape, and
 * every reader falls back to the default on a missing or malformed value.
 */

export const NEGATIVE_STOCK_POLICIES = ["refuse", "allow"] as const;
export type NegativeStockPolicy = (typeof NEGATIVE_STOCK_POLICIES)[number];

/** main-app's low-stock alert number (D-B5), as a default a business can change. */
export const LOW_STOCK_THRESHOLD_BOUNDS = { min: 0, max: 1_000_000, default: 10 } as const;

export interface InventorySettings {
  negativeStock: NegativeStockPolicy;
  lowStockThreshold: number;
  adjustmentApproval: boolean;
  countApproval: boolean;
  separateApprover: boolean;
  /** BT port wave 0: shared-feature switches (lib/business-type/type-defaults.ts). */
  collections: boolean;
  warrantyClaims: boolean;
  rfid: boolean;
  serialNumbers: boolean;
  deviceModels: boolean;
  specifications: boolean;
  invoiceCharges: boolean;
  customerProjects: boolean;
  deliveryVehicles: boolean;
  maxStock: boolean;
  /** BT port wave 2: Settings → Inventory "Sales orders" (posmic plan feature sales.orders). */
  salesOrders: boolean;
  /** BT port wave 3 (posmic plan feature `digital.goods`): codes, keys and files delivered after payment. */
  digitalGoods: boolean;
  customerMoq: boolean;
  requisitions: boolean;
  tags: boolean;
  assetMaintenance: boolean;
}

export const DEFAULT_INVENTORY_SETTINGS: InventorySettings = {
  negativeStock: "refuse",
  lowStockThreshold: LOW_STOCK_THRESHOLD_BOUNDS.default,
  adjustmentApproval: false,
  countApproval: false,
  separateApprover: false,
  collections: false,
  warrantyClaims: true,
  rfid: false,
  serialNumbers: false,
  deviceModels: false,
  specifications: false,
  invoiceCharges: false,
  customerProjects: false,
  deliveryVehicles: false,
  maxStock: false,
  salesOrders: false,
  digitalGoods: false,
  customerMoq: false,
  requisitions: false,
  tags: false,
  assetMaintenance: false,
};

function isNegativeStockPolicy(value: unknown): value is NegativeStockPolicy {
  return typeof value === "string" && (NEGATIVE_STOCK_POLICIES as readonly string[]).includes(value);
}

function isThreshold(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= LOW_STOCK_THRESHOLD_BOUNDS.min &&
    value <= LOW_STOCK_THRESHOLD_BOUNDS.max
  );
}

export function normalizeInventorySettings(raw: unknown): InventorySettings {
  const stored = isRecord(raw) ? raw : {};
  const defaults = DEFAULT_INVENTORY_SETTINGS;
  return {
    negativeStock: isNegativeStockPolicy(stored.negativeStock) ? stored.negativeStock : defaults.negativeStock,
    lowStockThreshold: isThreshold(stored.lowStockThreshold) ? stored.lowStockThreshold : defaults.lowStockThreshold,
    adjustmentApproval: readBoolean(stored.adjustmentApproval, defaults.adjustmentApproval),
    countApproval: readBoolean(stored.countApproval, defaults.countApproval),
    separateApprover: readBoolean(stored.separateApprover, defaults.separateApprover),
    collections: readBoolean(stored.collections, defaults.collections),
    warrantyClaims: readBoolean(stored.warrantyClaims, defaults.warrantyClaims),
    rfid: readBoolean(stored.rfid, defaults.rfid),
    serialNumbers: readBoolean(stored.serialNumbers, defaults.serialNumbers),
    deviceModels: readBoolean(stored.deviceModels, defaults.deviceModels),
    specifications: readBoolean(stored.specifications, defaults.specifications),
    invoiceCharges: readBoolean(stored.invoiceCharges, defaults.invoiceCharges),
    customerProjects: readBoolean(stored.customerProjects, defaults.customerProjects),
    deliveryVehicles: readBoolean(stored.deliveryVehicles, defaults.deliveryVehicles),
    maxStock: readBoolean(stored.maxStock, defaults.maxStock),
    salesOrders: readBoolean(stored.salesOrders, defaults.salesOrders),
    digitalGoods: readBoolean(stored.digitalGoods, defaults.digitalGoods),
    customerMoq: readBoolean(stored.customerMoq, defaults.customerMoq),
    requisitions: readBoolean(stored.requisitions, defaults.requisitions),
    tags: readBoolean(stored.tags, defaults.tags),
    assetMaintenance: readBoolean(stored.assetMaintenance, defaults.assetMaintenance),
  };
}

/** Validates a Settings → Inventory save in place. */
export function inventoryProblems(data: Record<string, unknown>): SectionProblems {
  const problems: SectionProblems = {};
  requireBoolean(data, "adjustmentApproval", problems, "inventory.adjustmentApproval");
  requireBoolean(data, "countApproval", problems, "inventory.countApproval");
  requireBoolean(data, "separateApprover", problems, "inventory.separateApprover");
  requireBoolean(data, "warrantyClaims", problems, "inventory.warrantyClaims");
  if (has(data, "negativeStock") && !isNegativeStockPolicy(data.negativeStock)) {
    addProblem(problems, "inventory.negativeStock", "Unknown negative stock policy");
  }
  if (has(data, "lowStockThreshold") && !isThreshold(data.lowStockThreshold)) {
    addProblem(
      problems,
      "inventory.lowStockThreshold",
      `lowStockThreshold must be a number between ${LOW_STOCK_THRESHOLD_BOUNDS.min} and ${LOW_STOCK_THRESHOLD_BOUNDS.max}`,
    );
  }
  return problems;
}

/** Whether a back-office movement may take a level below zero (D-E8). */
export function backOfficeMayGoNegative(settings: Pick<InventorySettings, "negativeStock">): boolean {
  return settings.negativeStock === "allow";
}

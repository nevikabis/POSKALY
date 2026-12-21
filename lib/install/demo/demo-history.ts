import "server-only";

import { asc, eq, inArray } from "drizzle-orm";
import { hasPermission } from "@/lib/access/permissions";
import { scopeOf, type LocationScope } from "@/lib/access/scope";
import { systemAccount } from "@/lib/accounting/accounts";
import type { AuditContext } from "@/lib/audit";
import { createFundTransfer } from "@/lib/banking/fund-transfers";
import { createOpeningBalance } from "@/lib/banking/opening-balances";
import { addDays, businessDay, dayStart } from "@/lib/dates/business-time";
import { createExpense, settleExpense } from "@/lib/expenses/expenses";
import { expenseCategories } from "@/lib/expenses/expense-categories";
import { takeMintedGiftCards } from "@/lib/gift-cards/gift-cards";
import { quantizeToCurrency } from "@/lib/intl/money";
import { createStockAdjustment } from "@/lib/inventory/adjustments";
import { createTransfer, receiveTransfer, shipTransfer } from "@/lib/inventory/transfers";
import { adjustLoyaltyPoints, loyaltyBalance, readLoyaltySettings } from "@/lib/loyalty/loyalty";
import type { PosOperator } from "@/lib/pos/operator";
import { saleViewerOfOperator } from "@/lib/sales/sale-access";
import { addCashEvent, closeRegisterSession, openRegisterSession, registerSessionTotals } from "@/lib/pos/register-session";
import { readSellableItems } from "@/lib/products/product-read";
import { receiveGoods } from "@/lib/purchasing/goods-receipts";
import { createPurchaseOrder, sendPurchaseOrder } from "@/lib/purchasing/purchase-orders";
import { createPurchaseReturn } from "@/lib/purchasing/purchase-returns";
import { createSupplierBill } from "@/lib/purchasing/supplier-bills";
import { recordSupplierPayment } from "@/lib/purchasing/supplier-payments";
import { runNotificationDigests } from "@/lib/notifications/scheduled-events";
import { recordCustomerReceipt } from "@/lib/receivables/customer-receipts";
import { collectBalance } from "@/lib/sales/collect-balance";
import { createSale } from "@/lib/sales/create-sale";
import { returnSale } from "@/lib/sales/return-sale";
import { roundSaleForCash } from "@/lib/sales/sale-rounding";
import { readRegisterSession } from "@/lib/pos/register-session-record";
import { getDb } from "@/lib/pg/client";
import { customers as customersTable, goodsReceiptLines, goodsReceipts, roles as rolesTable, sales, stockLevels } from "@/lib/pg/schema";
import { voidSale } from "@/lib/sales/void-sale";
import { normalizeTenderSettings } from "@/lib/settings/sections/tenders";
import { issueStoreCredit, storeCreditBalance } from "@/lib/store-credit/store-credit";
import { computeSaleTotals } from "@/lib/tax/sale-totals";
import { loadTaxTables } from "@/lib/tax/tax-data";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { writeDemoHr, type DemoHrSummary } from "@/lib/install/demo/demo-hr-history";
import { couponSaleDiscount } from "@/lib/marketing/coupons/coupon-rules";
import {
  customersAtLeast,
  sayNoInShop,
  sendDemoCampaign,
  unsubscribeFromLink,
  writeDemoCustomerMarketing,
  writeDemoMarketingSetup,
  type DemoCampaignSent,
  type DemoMarketingActor,
  type DemoMarketingIds,
} from "@/lib/install/demo/demo-marketing";
import { DEMO_IDS, type DemoCampaign, type DemoCoupon, type DemoProduct, type DemoShop, type DemoUser } from "@/lib/install/demo/demo-shop";
import { demoQuotationSteps } from "@/lib/install/demo/demo-quotation-steps";
import { writeDemoKioskHistory } from "@/lib/install/demo/demo-kiosk-history";
import { setClockTo } from "@/lib/install/demo/virtual-clock";

/**
 * Thirty days of the demo business, written through the real services.
 *
 * Every stock movement, journal, balance cache and document number below is
 * made by the service a screen would call — `createSale`, `receiveGoods`,
 * `recordCustomerReceipt` and the rest — so the books balance and the stock
 * adds up because the app made them, not because this file says so. The
 * seed's audit then checks exactly that (demo-books-audit.ts).
 *
 * Time: the seed process runs on a settable clock (virtual-clock.ts). Each
 * event sets it to its moment in the business's own timezone before it runs,
 * so a sale "at 14:20 eleven days ago" is stamped then by the services
 * themselves. Nothing is dated after the real now: today's events stop a
 * couple of minutes before it, and today's registers stay open.
 *
 * Deterministic: the same seed, the same sequence of choices (a seeded
 * random), whatever the day it runs on; only how much of today has happened
 * depends on the hour. Gift card codes are minted by the service, so they
 * differ per run (and are never printed).
 */

export interface DemoHistoryOptions {
  /** How many business days, today included (the demo uses 30). */
  days: number;
  /** The real time the history stops at. */
  until: Date;
  log?: (line: string) => void;
}

export interface DemoHistorySummary {
  days: number;
  sales: number;
  returns: number;
  purchaseOrders: number;
  goodsReceipts: number;
  bills: number;
  supplierPayments: number;
  expenses: number;
  transfers: number;
  customerReceipts: number;
  giftCards: number;
  quotations: number;
  /** HRM W3-C: the HR history (demo-hr-history.ts). */
  hr?: DemoHrSummary;
  /** CRM P22: campaigns sent, and sales that took the PLAT10 coupon. */
  campaigns: number;
  couponSales: number;
}

/** A small, fast, seeded random (mulberry32). */
function seeded(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!,
    weighted: <T>(list: readonly T[], weight: (item: T) => number): T => {
      const total = list.reduce((sum, item) => sum + weight(item), 0);
      let at = next() * total;
      for (const item of list) {
        at -= weight(item);
        if (at <= 0) return item;
      }
      return list[list.length - 1]!;
    },
  };
}


interface StaffActor {
  userId: string;
  name: string;
  scope: LocationScope;
  permissions: readonly string[];
  /** Inventory's actors carry it: cost fields are shown only with `products.view_cost`. */
  canViewCost: boolean;
  audit: AuditContext;
}

interface Person {
  user: DemoUser;
  operator: PosOperator;
  staff: StaffActor;
}

interface TillLine {
  productId: string;
  variantId?: string | null;
  qty: number;
  price?: number;
  giftCard?: { reloadCardId?: string | null } | null;
  /** The quotation line it sells (demo-quotation-steps.ts). */
  quotationLineId?: string;
}

interface TillTender {
  kind: "cash" | "card" | "bank" | "manual" | "store_credit" | "loyalty" | "gift_card";
  amount: number;
  tendered?: number;
  reference?: string;
  meta?: Record<string, unknown>;
}

interface SoldRecord {
  id: string;
  number: string;
  registerId: string;
  locationId: string;
  day: string;
  paidBy: "cash" | "card" | "other";
  lines: Array<{ id: string; productId: string; variantId: string | null; qty: number; tracks: boolean }>;
  customerId: string | null;
  returned: boolean;
}

/** Category key → how often its products sell (a till sells more water than earbuds). */
const CATEGORY_WEIGHT: Record<string, number> = { bev: 6, snk: 5, stp: 4, hh: 3, pc: 3, st: 2, ap: 1.2, acc: 1 };

/** What a branch keeps on the shelf, by category: the restock target per item (variant). */
const SHELF_TARGET: Record<string, { main: number; mall: number }> = {
  bev: { main: 80, mall: 30 },
  snk: { main: 60, mall: 25 },
  stp: { main: 150, mall: 0 },
  hh: { main: 30, mall: 8 },
  pc: { main: 30, mall: 12 },
  st: { main: 25, mall: 6 },
  ap: { main: 8, mall: 4 },
  acc: { main: 12, mall: 6 },
};

export async function writeDemoHistory(shop: DemoShop, options: DemoHistoryOptions): Promise<DemoHistorySummary> {
  const db = getDb();
  const log = options.log ?? (() => undefined);
  const tz = shop.business.timezone;
  const currency = shop.business.currency;
  const n = Math.max(1, Math.floor(options.days));
  const today = businessDay(options.until, tz);
  const days = Array.from({ length: n }, (_, index) => addDays(today, index - (n - 1)));
  const stopAt = options.until.getTime() - 2 * 60_000;
  const random = seeded(0x5eed_d3a0);
  const summary: DemoHistorySummary = {
    days: n,
    sales: 0,
    returns: 0,
    purchaseOrders: 0,
    goodsReceipts: 0,
    bills: 0,
    supplierPayments: 0,
    expenses: 0,
    transfers: 0,
    customerReceipts: 0,
    giftCards: 0,
    quotations: 0,
    campaigns: 0,
    couponSales: 0,
  };

  // ---- People ------------------------------------------------------------
  const roles = await db.select({ slug: rolesTable.slug, permissions: rolesTable.permissions }).from(rolesTable).where(eq(rolesTable.isSystem, true));
  const permissionsOf = new Map(roles.map((role) => [role.slug, role.permissions]));
  const people = new Map<DemoUser["key"], Person>();
  for (const user of shop.users) {
    const permissions = permissionsOf.get(user.roleSlug);
    if (!permissions) throw new Error(`The role "${user.roleSlug}" is missing: run the roles step first.`);
    const scope = scopeOf({ isOwner: user.isOwner, locationIds: user.locationIds, registerIds: user.registerIds });
    const audit: AuditContext = { userId: user._id, userEmail: user.email, userRole: user.isOwner ? "owner" : user.roleSlug };
    people.set(user.key, {
      user,
      operator: {
        id: user._id,
        name: user.name,
        email: user.email,
        isOwner: user.isOwner,
        roleSlug: user.roleSlug,
        permissions: [...permissions],
        locationIds: user.locationIds,
        registerIds: user.registerIds,
        switched: false,
      },
      staff: { userId: user._id, name: user.name, scope, permissions, canViewCost: user.isOwner || hasPermission(permissions, "products.view_cost"), audit },
    });
  }
  const person = (key: DemoUser["key"]) => people.get(key)!;

  // ---- Catalogue, as the till sees it --------------------------------------
  const categoryKeyOf = new Map(shop.categories.map((category) => [category._id, category.key]));
  const stockProducts = shop.products.filter((product) => product.kind === "stock");
  const giftCardProduct = shop.products.find((product) => product.kind === "gift_card")!;
  const wrapping = shop.products.find((product) => product.kind === "service")!;
  const kilo = DEMO_IDS.units.kilo;
  const productById = new Map(shop.products.map((product) => [product._id, product]));
  const categoryOf = (product: DemoProduct) => categoryKeyOf.get(product.categoryId ?? "") ?? "hh";
  /** Every sellable stock item: a product without variants, or each variant. */
  const items = stockProducts.flatMap((product) =>
    product.variants.length > 0
      ? product.variants.map((variant) => ({ product, variantId: variant._id }))
      : [{ product, variantId: null as string | null }],
  );

  const settings = await getSettingsLean();
  const tenderSettings = normalizeTenderSettings(settings.tenders);
  const { loyalty } = await readLoyaltySettings(settings);
  const bank = await systemAccount("bank");
  const cashOnHand = await systemAccount("cash_on_hand");
  const cashInTransit = await systemAccount("cash_in_transit");
  const categories = await expenseCategories();
  const category = (name: string) => {
    const found = categories.find((entry) => entry.name === name);
    if (!found) throw new Error(`Expense category "${name}" is missing`);
    return found.id;
  };

  // ---- Time --------------------------------------------------------------
  const at = (day: string, hhmm: string) => {
    const [hours, minutes] = hhmm.split(":").map(Number);
    return new Date(dayStart(day, tz).getTime() + ((hours ?? 0) * 60 + (minutes ?? 0)) * 60_000);
  };
  /** A day's events, run in time order. */
  type Event = { when: Date; label: string; run: () => Promise<void> };
  const dayFor = (fraction: number) => Math.min(n - 1, Math.max(0, Math.round(fraction * (n - 1))));
  const key = (...parts: Array<string | number>) => `demo-${parts.join("-")}`.slice(0, 64);

  // ---- Stock, read where it lives -----------------------------------------
  const levelKey = (productId: string, variantId: string | null, locationId: string) => `${productId}:${variantId ?? ""}:${locationId}`;
  async function onHandAt(locationId: string): Promise<Map<string, number>> {
    const levels = await db
      .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, locationId: stockLevels.locationId, onHand: stockLevels.onHand })
      .from(stockLevels)
      .where(eq(stockLevels.locationId, locationId));
    return new Map(levels.map((level) => [levelKey(level.productId, level.variantId, level.locationId), level.onHand]));
  }

  // ---- Pricing: the same engine createSale prices with ---------------------
  /** A sale's total; with `coupon`, after the sale discount it gives, judged on the lines as createSale judges it. */
  async function quote(lines: TillLine[], locationId: string, exempt = false, coupon?: Pick<DemoCoupon, "type" | "value" | "maxDiscount">): Promise<number> {
    const tables = await loadTaxTables();
    const sellable = await readSellableItems(
      lines.map((line) => ({ productId: line.productId, variantId: line.variantId ?? null })),
      { locationId, tables },
    );
    const items = sellable.map((item, index) => ({
      price: item.kind === "gift_card" ? quantizeToCurrency(lines[index]!.price ?? 0, currency) : item.price,
      quantity: lines[index]!.qty,
      lineDiscount: null,
      group: item.chargeTax && item.kind !== "gift_card" ? item.taxGroup : null,
    }));
    const totals = computeSaleTotals({
      items,
      discount: coupon ? couponSaleDiscount(coupon, computeSaleTotals({ items, currency }).discountedSubtotal) : null,
      pricesIncludeTax: tables.pricesIncludeTax,
      exempt,
      rounding: tables.rounding,
      currency,
    });
    return totals.total;
  }
  /** The cash part after the till's cash rounding, given what other tenders pay. */
  const cashPartOf = (exactTotal: number, nonCash: number) =>
    roundSaleForCash({ exactTotal, nonCashPaid: nonCash, hasCash: true, rounding: tenderSettings.cashRounding, currency }).cashPart ?? 0;
  const tenderedFor = (amount: number) => {
    for (const note of [20, 50, 100, 500, 1000]) if (amount <= note) return note;
    return Math.ceil(amount / 500) * 500;
  };

  // ---- The till ----------------------------------------------------------
  const registers = shop.registers;
  const openSessions = new Map<string, string>(); // registerId → session id
  const drops = new Map<string, number>(); // locationId → cash taken to the bank yesterday
  const sold: SoldRecord[] = [];
  const giftCards: Array<{ giftCardId: string; code: string; amount: number }> = [];
  const operatorAt = (registerId: string) => (registerId === DEMO_IDS.registers.k1 ? person("mallCashier") : person("cashier"));

  interface SaleRequest {
    day: string;
    registerId: string;
    operator: PosOperator;
    lines: TillLine[];
    customerId?: string | null;
    tenders?: TillTender[];
    /** How to pay when `tenders` is not given. */
    pay?: "cash" | "card" | "split" | "bank";
    onCredit?: boolean;
    deposit?: boolean;
    exempt?: boolean;
    /** The quotation the sale is made from. */
    quotationId?: string;
    /** A coupon typed at the till (CRM §4.10): its shared code goes on the sale. */
    coupon?: DemoCoupon;
    ref: string;
  }

  async function sell(request: SaleRequest): Promise<SoldRecord> {
    const register = registers.find((entry) => entry._id === request.registerId)!;
    const locationId = register.locationId;
    let tenders = request.tenders;
    let paidBy: SoldRecord["paidBy"] = "other";
    if (!tenders && !request.onCredit) {
      const exact = await quote(request.lines, locationId, request.exempt, request.coupon);
      if (request.pay === "card") {
        tenders = [{ kind: "card", amount: exact }];
        paidBy = "card";
      } else if (request.pay === "bank") {
        tenders = [{ kind: "bank", amount: exact, reference: "Mobile wallet" }];
      } else if (request.pay === "split" && exact >= 200) {
        const card = Math.floor(exact / 2 / 100) * 100;
        const cash = cashPartOf(exact, card);
        tenders = [
          { kind: "card", amount: card },
          { kind: "cash", amount: cash, tendered: tenderedFor(cash) },
        ];
      } else {
        const cash = cashPartOf(exact, 0);
        tenders = [{ kind: "cash", amount: cash, tendered: tenderedFor(cash) }];
        paidBy = "cash";
      }
    }
    const result = await createSale(
      {
        channel: "pos",
        registerId: register._id,
        registerSessionId: openSessions.get(register._id) ?? null,
        clientRequestId: key("sale", request.ref),
        customerId: request.customerId ?? null,
        lines: request.lines.map((line) => ({
          productId: line.productId,
          variantId: line.variantId ?? null,
          qty: line.qty,
          ...(line.price !== undefined ? { price: line.price } : {}),
          ...(line.giftCard ? { giftCard: line.giftCard } : {}),
          ...(line.quotationLineId ? { quotationLineId: line.quotationLineId } : {}),
        })),
        ...(request.quotationId ? { quotationId: request.quotationId } : {}),
        tenders: tenders ?? [],
        onCredit: request.onCredit ?? false,
        deposit: request.deposit ?? false,
        ...(request.coupon ? { coupon: { code: request.coupon.code } } : {}),
      },
      { operator: request.operator, sessionUserId: request.operator.id, audit: auditOf(request.operator) },
    );
    summary.sales += 1;
    const record: SoldRecord = {
      id: String(result.sale._id),
      number: result.sale.number,
      registerId: register._id,
      locationId,
      day: request.day,
      paidBy,
      lines: result.sale.lines.map((line) => ({
        id: String(line._id),
        productId: String(line.productId),
        variantId: line.variantId ? String(line.variantId) : null,
        qty: line.qty,
        tracks: productById.get(String(line.productId))?.kind === "stock",
      })),
      customerId: request.customerId ?? null,
      returned: false,
    };
    sold.push(record);
    return record;
  }

  function auditOf(operator: PosOperator): AuditContext {
    return { userId: operator.id, userEmail: operator.email, userRole: operator.isOwner ? "owner" : (operator.roleSlug ?? undefined) };
  }

  /** Up to `count` lines the branch has on its shelf. */
  async function pickLines(locationId: string, count: number): Promise<TillLine[]> {
    const shelf = await onHandAt(locationId);
    const lines: TillLine[] = [];
    const used = new Set<string>();
    for (let attempt = 0; attempt < count * 4 && lines.length < count; attempt += 1) {
      const item = random.weighted(items, (entry) => CATEGORY_WEIGHT[categoryOf(entry.product)] ?? 1);
      const lineKey = levelKey(item.product._id, item.variantId, locationId);
      if (used.has(lineKey)) continue;
      const byWeight = item.product.unitId === kilo;
      const cheap = ["bev", "snk"].includes(categoryOf(item.product));
      const qty = byWeight ? random.pick([0.5, 1, 1, 1.5, 2, 2.5, 5]) : cheap ? random.int(1, 4) : random.int(1, 2);
      if ((shelf.get(lineKey) ?? 0) < qty) continue;
      used.add(lineKey);
      lines.push({ productId: item.product._id, variantId: item.variantId, qty });
    }
    return lines;
  }

  // ---- Purchasing --------------------------------------------------------
  interface Received {
    id: string;
    supplierId: string;
    locationId: string;
    lines: Array<{ id: string; productId: string; quantity: number; unitCost: number }>;
  }
  const receivedBySupplier = new Map<string, Received[]>();
  const bills: Array<{ id: string; supplierId: string; dueDay: string; total: number }> = [];

  /** The lines a supplier's restock order carries for a branch: what is below its target. */
  async function restockLines(supplierId: string, locationId: string, everything: boolean) {
    const shelf = everything ? new Map<string, number>() : await onHandAt(locationId);
    const lines: Array<{ productId: string; variantId: string | null; quantity: number; unitCost: number }> = [];
    for (const { product, variantId } of items) {
      if (product.defaultSupplierId !== supplierId) continue;
      const target = SHELF_TARGET[categoryOf(product)]?.main ?? 20;
      const have = shelf.get(levelKey(product._id, variantId, locationId)) ?? 0;
      const reorder = product.reorderLevel ?? 10;
      if (!everything && have > reorder * 2) continue;
      const quantity = Math.max(0, target - Math.max(0, have));
      if (quantity <= 0) continue;
      const variant = variantId ? product.variants.find((entry) => entry._id === variantId) : null;
      lines.push({ productId: product._id, variantId, quantity, unitCost: variant?.cost ?? product.cost ?? 0 });
    }
    return lines;
  }

  /** What each sent order still waits for, by order line. */
  const awaited = new Map<string, { supplierId: string; ref: string; lines: Array<{ id: string; quantity: number }>; drops: number }>();
  /** Deliveries due on a later day: day → the orders and the share each brings. */
  const deliveries = new Map<string, Array<{ hhmm: string; orderId: string; share: number }>>();

  /** The purchaser drafts an order and the manager sends it; its goods come on the days given. */
  async function placeOrder(params: {
    supplierId: string;
    lines: Array<{ productId: string; variantId: string | null; quantity: number; unitCost: number }>;
    orderAt: Date;
    deliveries: Array<{ day: string; hhmm: string; share: number }>;
    expectedDay?: string;
    ref: string;
  }): Promise<void> {
    if (params.lines.length === 0) return;
    setClockTo(params.orderAt);
    const draft = await createPurchaseOrder(
      {
        supplierId: params.supplierId,
        locationId: DEMO_IDS.main,
        pricesIncludeTax: false,
        send: false,
        ...(params.expectedDay ? { expectedDate: at(params.expectedDay, "12:00") } : {}),
        lines: params.lines.map((line) => ({ productId: line.productId, variantId: line.variantId, quantity: line.quantity, unitCost: line.unitCost })),
      },
      person("purchaser").staff,
    );
    summary.purchaseOrders += 1;
    setClockTo(params.orderAt.getTime() + 20 * 60_000);
    await sendPurchaseOrder(draft.id, person("manager").staff);
    awaited.set(draft.id, { supplierId: params.supplierId, ref: params.ref, lines: draft.lines.map((line) => ({ id: line.id, quantity: line.quantity })), drops: 0 });
    for (const delivery of params.deliveries) {
      const list = deliveries.get(delivery.day) ?? [];
      list.push({ hhmm: delivery.hhmm, orderId: draft.id, share: delivery.share });
      deliveries.set(delivery.day, list);
    }
  }

  /** The stock keeper receives a share of what an order still waits for (1 = all of it). */
  async function receiveDelivery(orderId: string, share: number): Promise<void> {
    const order = awaited.get(orderId);
    if (!order) return;
    const lines = order.lines
      .map((line) => ({ ...line, take: share >= 1 ? line.quantity : Math.floor(line.quantity * share) }))
      .filter((line) => line.take > 0);
    if (lines.length === 0) return;
    order.drops += 1;
    const grn = await receiveGoods(
      {
        purchaseOrderId: orderId,
        supplierReference: `DN-${order.ref}-${order.drops}`.toUpperCase(),
        lines: lines.map((line) => ({ purchaseOrderLineId: line.id, quantity: line.take })),
        requestKey: key("grn", order.ref, order.drops),
      },
      person("stockKeeper").staff,
    );
    summary.goodsReceipts += 1;
    const list = receivedBySupplier.get(order.supplierId) ?? [];
    list.push({
      id: grn.id,
      supplierId: order.supplierId,
      locationId: DEMO_IDS.main,
      lines: grn.lines.map((line) => ({ id: line.id, productId: line.productId, quantity: line.quantity, unitCost: line.unitCost })),
    });
    receivedBySupplier.set(order.supplierId, list);
    order.lines = order.lines.map((line) => ({ ...line, quantity: line.quantity - (lines.find((entry) => entry.id === line.id)?.take ?? 0) }));
    if (order.lines.every((line) => line.quantity <= 0)) awaited.delete(orderId);
  }

  async function billReceipts(params: { supplierId: string; at: Date; ref: string; variance?: number; freight?: number; dueDay?: string }) {
    const received = (receivedBySupplier.get(params.supplierId) ?? []).splice(0);
    if (received.length === 0) return null;
    setClockTo(params.at);
    const lines = received.flatMap((grn) =>
      grn.lines.map((line, index) => ({
        kind: "goods" as const,
        goodsReceiptLineId: line.id,
        quantity: line.quantity,
        // One line billed a little dearer than it was received at (a price variance).
        unitPrice: index === 0 && params.variance ? line.unitCost + params.variance : line.unitCost,
      })),
    );
    const bill = await createSupplierBill(
      {
        supplierId: params.supplierId,
        locationId: DEMO_IDS.main,
        supplierReference: `INV-${params.ref}`.toUpperCase(),
        pricesIncludeTax: false,
        ...(params.dueDay ? { dueDate: at(params.dueDay, "12:00") } : {}),
        lines: [
          ...lines,
          ...(params.freight ? [{ kind: "charge" as const, description: "Delivery charge", quantity: 1, unitPrice: params.freight, taxGroupId: null }] : []),
        ],
        requestKey: key("bill", params.ref),
      },
      person("accountant").staff,
    );
    summary.bills += 1;
    bills.push({ id: bill.id, supplierId: params.supplierId, dueDay: businessDay(new Date(bill.dueDate ?? bill.billDate), tz), total: bill.total });
    return bill;
  }

  async function paySupplier(supplierId: string, amount: number, when: Date, ref: string) {
    setClockTo(when);
    await recordSupplierPayment(
      { supplierId, locationId: DEMO_IDS.main, amount, method: "Bank transfer", accountId: bank.id, autoAllocate: true, allocations: [], requestKey: key("pay", ref) },
      person("accountant").staff,
    );
    summary.supplierPayments += 1;
  }

  // ---- Inventory between branches -------------------------------------------
  async function stockTheMall(day: string, ref: string, rejectOne: boolean) {
    const mall = await onHandAt(DEMO_IDS.mall);
    const main = await onHandAt(DEMO_IDS.main);
    const lines: Array<{ productId: string; variantId: string | null; quantity: number }> = [];
    for (const { product, variantId } of items) {
      const target = SHELF_TARGET[categoryOf(product)]?.mall ?? 0;
      if (target <= 0) continue;
      const have = mall.get(levelKey(product._id, variantId, DEMO_IDS.mall)) ?? 0;
      if (have > (product.reorderLevel ?? 10) / 2 && have >= target / 2) continue;
      const spare = (main.get(levelKey(product._id, variantId, DEMO_IDS.main)) ?? 0) - (product.reorderLevel ?? 10);
      const quantity = Math.min(target - Math.max(0, have), Math.floor(spare));
      if (quantity > 0) lines.push({ productId: product._id, variantId, quantity });
    }
    if (lines.length === 0) return;
    const keeper = person("stockKeeper").staff;
    setClockTo(at(day, "09:00"));
    const transfer = await createTransfer(
      { fromLocationId: DEMO_IDS.main, toLocationId: DEMO_IDS.mall, items: lines, status: "ready_to_ship", note: "Weekly top-up", requestKey: key("trf", ref) },
      keeper,
    );
    setClockTo(at(day, "09:20"));
    await shipTransfer(transfer.id, keeper);
    setClockTo(at(day, "09:50"));
    await receiveTransfer(
      transfer.id,
      {
        lines: lines.map((line, index) => ({
          productId: line.productId,
          variantId: line.variantId,
          accepted: rejectOne && index === 0 ? line.quantity - 1 : line.quantity,
          rejected: rejectOne && index === 0 ? 1 : 0,
        })),
        ...(rejectOne ? { note: "One arrived crushed" } : {}),
      },
      keeper,
      key("trf-in", ref),
    );
    summary.transfers += 1;
  }

  // =========================================================================
  // The days
  // =========================================================================
  const firstDay = days[0]!;
  const supplierByKey = new Map(shop.suppliers.map((supplier) => [supplier.key, supplier]));
  const supplier = (supplierKey: string) => supplierByKey.get(supplierKey)!._id;
  const customers = shop.customers;
  const walkInEligible = customers.filter((customer) => !customer.company);
  const customerWeight = (customer: (typeof customers)[number]) => (customer.tags.includes("vip") ? 3 : 1);

  // The business before its first day: money in the bank and the drawers' cash.
  setClockTo(at(addDays(firstDay, -1), "18:00"));
  const owner = person("owner").staff;
  await createOpeningBalance({ accountId: bank.id, amount: 400_000, day: addDays(firstDay, -1), note: "Bank balance carried over", requestKey: key("ob-bank") }, owner);
  await createOpeningBalance({ accountId: cashOnHand.id, amount: 20_000, day: addDays(firstDay, -1), note: "Cash in the shop carried over", requestKey: key("ob-cash") }, owner);
  // The counter's sign-up sheet: birthdays, languages and who agreed to offers (CRM P22).
  await writeDemoCustomerMarketing(shop, { id: owner.userId });

  // ---- Marketing (CRM P22): its templates, segments and coupon, two campaigns, PLAT10 at the till.
  const ownerPerson = person("owner");
  const marketer: DemoMarketingActor = {
    userId: ownerPerson.user._id,
    audit: ownerPerson.staff.audit,
    viewer: { locationIds: null, sales: true, dues: true },
  };
  const plat10 = shop.marketing.coupons.find((coupon) => coupon.key === "plat10")!;
  const couponTiers = new Set(plat10.eligibility.tiers);
  // The least lifetime points of a tier PLAT10 is for: the campaign waits for a few such customers.
  const couponThreshold = Math.min(...shop.marketing.tiers.filter((tier) => couponTiers.has(tier.name)).map((tier) => tier.threshold));
  const campaignOf = (campaignKey: DemoCampaign["key"]) => shop.marketing.campaigns.find((campaign) => campaign.key === campaignKey)!;
  let marketingIds: DemoMarketingIds | null = null;
  let freshSent: DemoCampaignSent | null = null;
  let weekendSent: { at: number; reached: string[] } | null = null;
  const couponUsedBy = new Set<string>();

  // Special days, spread over however many days there are.
  const SPECIAL = {
    welcomePoints: dayFor(0.04),
    firstRedeem: dayFor(0.08),
    giftCardsSold: dayFor(0.1),
    deposit: dayFor(0.12),
    storeCreditSale: dayFor(0.15),
    giftRedeem1: dayFor(0.2),
    depositBalance: dayFor(0.22),
    storeCreditReturn: dayFor(0.25),
    goodwill: dayFor(0.3),
    voided: dayFor(0.32),
    purchaseReturn: dayFor(0.33),
    storeCreditSpend: dayFor(0.38),
    giftReload: dayFor(0.42),
    damaged: dayFor(0.35),
    goodwillSpend: dayFor(0.5),
    giftRedeem2: dayFor(0.55),
    receipt1: dayFor(0.48),
    found: dayFor(0.66),
    giftRedeem3: dayFor(0.75),
    overduePo: Math.max(0, n - 6),
    billDueTomorrow: Math.max(0, n - 3),
    receipt2: Math.max(0, n - 4),
    saidNo: dayFor(0.3),
    marketingSetup: dayFor(0.4),
    freshCampaign: dayFor(campaignOf("fresh").at),
    weekendFrom: dayFor(campaignOf("weekend").at),
    weekendBy: dayFor(0.9),
  };

  // Four quotations, one made into a sale on account (docs/QUOTATION_PLAN.md W2-C).
  const quotationsWritten = { count: 0 };
  const quotationSteps = demoQuotationSteps(
    {
      shop,
      days,
      dayFor,
      actor: (who) => {
        const { user, staff } = person(who);
        return { userId: staff.userId, name: staff.name, isOwner: user.isOwner, scope: staff.scope, permissions: staff.permissions, audit: staff.audit };
      },
      sellQuotation: async (quotation, day, lines) => {
        await sell({
          day,
          registerId: DEMO_IDS.registers.r1,
          operator: person("manager").operator,
          customerId: quotation.customerId,
          onCredit: true,
          quotationId: quotation._id,
          lines,
          ref: `${day}-${quotation.number}`,
        });
      },
      onHand: async (productId) => (await onHandAt(DEMO_IDS.main)).get(levelKey(productId, null, DEMO_IDS.main)) ?? 0,
      key,
    },
    quotationsWritten,
  );

  let depositSale: SoldRecord | null = null;
  let electricity: { id: string; version: number } | null = null;
  let storeCreditBuy: SoldRecord | null = null;

  for (const [index, day] of days.entries()) {
    const isToday = index === n - 1;
    const events: Event[] = [];
    const push = (hhmm: string, label: string, run: () => Promise<void>) => events.push({ when: at(day, hhmm), label, run });
    const weekday = new Date(`${day}T12:00:00Z`).getUTCDay(); // 5 = Friday, the busiest day here

    // ---- Purchasing ----------------------------------------------------
    for (const delivery of deliveries.get(day) ?? []) {
      push(delivery.hhmm, "goods received", () => receiveDelivery(delivery.orderId, delivery.share));
    }
    if (index === 0) {
      for (const supplierKey of ["delta", "green", "metro", "urban", "nova"]) {
        push("07:30", `opening order ${supplierKey}`, async () => {
          const lines = await restockLines(supplier(supplierKey), DEMO_IDS.main, true);
          await placeOrder({ supplierId: supplier(supplierKey), lines, orderAt: at(day, "07:30"), deliveries: [], ref: `${day}-${supplierKey}` });
        });
      }
      // The opening orders arrive the same morning, before the doors open.
      push("08:30", "opening deliveries", async () => {
        for (const orderId of [...awaited.keys()]) await receiveDelivery(orderId, 1);
      });
      push("09:30", "opening bills", async () => {
        await billReceipts({ supplierId: supplier("delta"), at: at(day, "09:30"), ref: `${day}-delta` });
        await billReceipts({ supplierId: supplier("green"), at: at(day, "09:31"), ref: `${day}-green` });
        await billReceipts({ supplierId: supplier("metro"), at: at(day, "09:32"), ref: `${day}-metro`, variance: 2, freight: 800 });
        await billReceipts({ supplierId: supplier("urban"), at: at(day, "09:33"), ref: `${day}-urban` });
        const nova = await billReceipts({ supplierId: supplier("nova"), at: at(day, "09:34"), ref: `${day}-nova` });
        // Nova is paid on delivery.
        if (nova) await paySupplier(supplier("nova"), nova.total, at(day, "09:40"), `${day}-nova`);
      });
    }
    if (index > 0 && index % 6 === 0 && index <= n - 2) {
      for (const supplierKey of ["delta", "green", "metro", "urban", "nova"]) {
        push("08:00", `restock ${supplierKey}`, async () => {
          const lines = await restockLines(supplier(supplierKey), DEMO_IDS.main, false);
          // Metro delivers in two drops; the others in one, the next morning.
          const drops = supplierKey === "metro"
            ? [{ day: addDays(day, 1), hhmm: "08:30", share: 0.6 }, { day: addDays(day, 2), hhmm: "08:30", share: 1 }]
            : [{ day: addDays(day, 1), hhmm: "08:30", share: 1 }];
          await placeOrder({ supplierId: supplier(supplierKey), lines, orderAt: at(day, "08:00"), deliveries: drops, expectedDay: addDays(day, 1), ref: `${day}-${supplierKey}` });
        });
      }
    }
    if (index > 1 && index % 6 === 2) {
      push("15:00", "bills", async () => {
        for (const [offset, supplierKey] of ["delta", "green", "metro", "urban", "nova"].entries()) {
          const bill = await billReceipts({
            supplierId: supplier(supplierKey),
            at: at(day, `15:0${offset}`),
            ref: `${day}-${supplierKey}`,
          });
          if (bill && supplierKey === "nova") await paySupplier(supplier("nova"), bill.total, at(day, "15:10"), `${day}-nova`);
        }
      });
    }
    // Bills are paid on their due day — except that Green Valley's last ones
    // slip in the final week, so the payables aging has something overdue.
    push("16:00", "supplier payments", async () => {
      const due = bills.filter(
        (bill) => bill.total > 0 && bill.dueDay <= day && bill.supplierId !== supplier("nova") && !(bill.supplierId === supplier("green") && index > n - 7),
      );
      const bySupplier = new Map<string, number>();
      for (const bill of due) bySupplier.set(bill.supplierId, (bySupplier.get(bill.supplierId) ?? 0) + bill.total);
      for (const [supplierId, amount] of bySupplier) await paySupplier(supplierId, amount, at(day, "16:00"), `${day}-${supplierId.slice(-4)}`);
      for (const bill of due) bill.total = 0;
    });
    // A service bill (no goods) from Delta, due tomorrow: the bell's "bill due" reminder has one.
    if (index === SPECIAL.billDueTomorrow && n >= 4) {
      push("15:45", "a bill due tomorrow", async () => {
        const bill = await createSupplierBill(
          {
            supplierId: supplier("delta"),
            locationId: DEMO_IDS.main,
            supplierReference: `INV-${day}-STAND`,
            pricesIncludeTax: false,
            dueDate: at(addDays(today, 1), "12:00"),
            lines: [{ kind: "charge", description: "Drinks fridge rental, this month", quantity: 1, unitPrice: 2_500, taxGroupId: null }],
            requestKey: key("bill", day, "stand"),
          },
          person("accountant").staff,
        );
        summary.bills += 1;
        bills.push({ id: bill.id, supplierId: supplier("delta"), dueDay: addDays(today, 1), total: bill.total });
      });
    }
    // Metro is paid part of its opening bill early (the bill shows "partly paid").
    if (index === dayFor(0.6) && n >= 3) {
      push("16:05", "part payment", async () => {
        const first = bills.find((bill) => bill.supplierId === supplier("metro") && bill.total > 0);
        if (!first) return;
        const part = Math.round(first.total / 2);
        await paySupplier(first.supplierId, part, at(day, "16:05"), `${day}-metro-part`);
        first.total -= part;
      });
    }
    if (index === SPECIAL.overduePo && n >= 7) {
      push("08:10", "an order still waiting", async () => {
        const lines = (await restockLines(supplier("urban"), DEMO_IDS.main, true)).slice(0, 3).map((line) => ({ ...line, quantity: 6 }));
        await placeOrder({ supplierId: supplier("urban"), lines, orderAt: at(day, "08:10"), deliveries: [], expectedDay: addDays(day, 3), ref: `${day}-urban-late` });
      });
    }
    if (index === SPECIAL.purchaseReturn) {
      push("11:00", "goods back to the supplier", async () => {
        // Two units of the first opening Metro line arrived damaged.
        const [order] = await db
          .select({ _id: goodsReceipts._id })
          .from(goodsReceipts)
          .where(eq(goodsReceipts.supplierId, supplier("metro")))
          .orderBy(asc(goodsReceipts.createdAt), asc(goodsReceipts._id))
          .limit(1);
        if (!order) return;
        const [line] = await db
          .select({ _id: goodsReceiptLines._id })
          .from(goodsReceiptLines)
          .where(eq(goodsReceiptLines.goodsReceiptId, order._id))
          .orderBy(asc(goodsReceiptLines.position))
          .limit(1);
        await createPurchaseReturn(
          { goodsReceiptId: order._id, reason: "damaged", note: "Leaking bottles", lines: [{ goodsReceiptLineId: line!._id, quantity: 2 }], requestKey: key("dn", day) },
          person("purchaser").staff,
        );
      });
    }

    // ---- Stock between branches and corrections --------------------------
    if (index % 7 === 0 && !isToday) {
      push("09:00", "mall top-up", () => stockTheMall(day, day, index === 14));
    }
    if (index === SPECIAL.damaged) {
      push("11:15", "damaged stock", async () => {
        const water = shop.products.find((product) => product.name === "Mineral Water 1.5L")!;
        await createStockAdjustment(
          { locationId: DEMO_IDS.main, reason: "damaged", note: "Dropped from the top shelf", lines: [{ productId: water._id, qtyChange: -2 }], origin: "manual", requestKey: key("adj", day) },
          person("stockKeeper").staff,
        );
      });
    }
    if (index === SPECIAL.found && index > SPECIAL.damaged) {
      push("11:20", "found stock", async () => {
        const pens = shop.products.find((product) => product.name === "Ballpoint Pens 10 Pack")!;
        const shelf = await onHandAt(DEMO_IDS.mall);
        if ((shelf.get(levelKey(pens._id, null, DEMO_IDS.mall)) ?? 0) <= 0) return;
        await createStockAdjustment(
          { locationId: DEMO_IDS.mall, reason: "found", note: "Found behind the counter", lines: [{ productId: pens._id, qtyChange: 1 }], origin: "manual", requestKey: key("adj", day, "found") },
          person("stockKeeper").staff,
        );
      });
    }

    // ---- Money in the back office ----------------------------------------
    if (index === dayFor(0.03)) {
      push("14:00", "rent", async () => {
        const accountant = person("accountant").staff;
        await createExpense({ day, locationId: DEMO_IDS.main, categoryAccountId: category("Rent & utilities"), amount: 45_000, description: "Shop rent, Main Branch", payee: "Lake Road Properties", paidAccountId: bank.id, requestKey: key("exp", "rent-main") }, accountant);
        await createExpense({ day, locationId: DEMO_IDS.mall, categoryAccountId: category("Rent & utilities"), amount: 30_000, description: "Unit rent, Mall Outlet", payee: "City Mall Management", paidAccountId: bank.id, requestKey: key("exp", "rent-mall") }, accountant);
        summary.expenses += 2;
      });
    }
    if (index === dayFor(0.1)) {
      push("14:10", "electricity bill", async () => {
        const bill = await createExpense({ day, locationId: DEMO_IDS.main, categoryAccountId: category("Rent & utilities"), amount: 6_500, description: "Electricity, last month", payee: "Power Distribution Co.", paidAccountId: null, requestKey: key("exp", "power") }, person("accountant").staff);
        electricity = { id: bill.id, version: bill.version };
        summary.expenses += 1;
      });
    }
    if (index === dayFor(0.4)) {
      push("14:20", "electricity paid", async () => {
        if (!electricity) return;
        await settleExpense(electricity.id, { version: electricity.version, accountId: bank.id }, person("accountant").staff);
      });
    }
    if (index === dayFor(0.17)) {
      push("14:30", "ads", async () => {
        await createExpense({ day, locationId: null, categoryAccountId: category("Marketing & advertising"), amount: 3_000, description: "Social media ads", payee: "Ads platform", paidAccountId: bank.id, requestKey: key("exp", "ads") }, person("accountant").staff);
        summary.expenses += 1;
      });
    }
    if (index === dayFor(0.27)) {
      push("14:40", "packaging", async () => {
        await createExpense({ day, locationId: DEMO_IDS.main, categoryAccountId: category("Packaging & delivery"), amount: 1_200, description: "Carrier bags", payee: "Local supplier", paidAccountId: cashOnHand.id, requestKey: key("exp", "bags") }, person("accountant").staff);
        summary.expenses += 1;
      });
    }
    if (index === dayFor(0.5)) {
      push("14:50", "internet", async () => {
        await createExpense({ day, locationId: DEMO_IDS.main, categoryAccountId: category("Software & subscriptions"), amount: 1_500, description: "Internet, this month", payee: "City Broadband", paidAccountId: bank.id, requestKey: key("exp", "internet") }, person("accountant").staff);
        summary.expenses += 1;
      });
    }
    if (index === dayFor(0.66)) {
      push("15:20", "printer repair", async () => {
        await createExpense({ day, locationId: DEMO_IDS.mall, categoryAccountId: category("Equipment & repairs"), amount: 2_200, description: "Receipt printer repair", payee: "Tech Fix", paidAccountId: cashOnHand.id, requestKey: key("exp", "printer") }, person("accountant").staff);
        summary.expenses += 1;
      });
    }
    // Salaries are not an expense here: the demo pays them through a pay run (demo-hr-history.ts).
    // Yesterday's cash drops reach the bank.
    if (index > 0) {
      push("11:30", "cash to the bank", async () => {
        for (const [locationId, amount] of drops) {
          if (amount <= 0) continue;
          await createFundTransfer(
            { fromAccountId: cashInTransit.id, toAccountId: bank.id, amount, locationId, note: "Yesterday's takings banked", requestKey: key("ft", day, locationId.slice(-4)) },
            person("manager").staff,
          );
        }
        drops.clear();
      });
    }

    // ---- The registers -------------------------------------------------
    for (const register of registers) {
      push("10:00", `open ${register.code}`, async () => {
        const { session } = await openRegisterSession({
          registerId: register._id,
          openingFloat: register.code === "R1" ? 3_000 : 2_000,
          requestId: key("open", register.code, day),
          operator: operatorAt(register._id).operator,
        });
        openSessions.set(register._id, String(session._id));
      });
    }

    // Ordinary sales through the day.
    const busy = weekday === 5 ? 1.4 : weekday === 6 ? 1.2 : 1;
    for (const register of registers) {
      const base = register.code === "R1" ? 9 : register.code === "R2" ? 5 : 7;
      const count = Math.round((base + random.int(-2, 3)) * busy);
      const minutes = Array.from({ length: count }, () => random.int(10 * 60 + 15, 20 * 60 + 45)).sort((a, b) => a - b);
      for (const [saleNo, minute] of minutes.entries()) {
        const hhmm = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
        const roll = random.next();
        const lineCount = random.weighted([1, 2, 3, 4], (k) => (k === 1 ? 4 : k === 2 ? 3 : k === 3 ? 2 : 1));
        const named = random.next() < 0.35;
        const customer = named ? random.weighted(walkInEligible, customerWeight) : null;
        const pay: SaleRequest["pay"] = roll < 0.55 ? "cash" : roll < 0.82 ? "card" : roll < 0.93 ? "split" : "bank";
        const wantsWrap = random.next() < 0.04;
        const wantsPoints = random.next() < 0.5;
        push(hhmm, `sale ${register.code}`, async () => {
          const lines = await pickLines(register.locationId, lineCount);
          if (lines.length === 0) return;
          if (wantsWrap) lines.push({ productId: wrapping._id, qty: 1 });
          const operator = operatorAt(register._id).operator;
          const ref = `${day}-${register.code}-${saleNo}`;
          // A regular with enough points spends some of them.
          if (customer && wantsPoints && loyalty.enabled) {
            const points = await loyaltyBalance(customer._id);
            const exact = await quote(lines, register.locationId);
            const maxValue = Math.floor((exact * loyalty.maxRedeemPercent) / 100);
            const spend = Math.min(points, Math.floor(maxValue / loyalty.valuePerPoint));
            if (spend >= loyalty.minRedeemPoints && spend > 0) {
              const value = quantizeToCurrency(spend * loyalty.valuePerPoint, currency);
              const cash = cashPartOf(exact, value);
              await sell({
                day, registerId: register._id, operator, lines, customerId: customer._id, ref,
                tenders: [{ kind: "loyalty", amount: value, meta: { points: spend } }, { kind: "cash", amount: cash, tendered: tenderedFor(cash) }],
              });
              return;
            }
          }
          await sell({ day, registerId: register._id, operator, lines, customerId: customer?._id ?? null, pay, ref });
        });
      }
    }

    // A return now and then, the same day or a few days on, at the branch that sold it.
    if (index > 0 && index % 2 === 1) {
      push("17:30", "a return", async () => {
        // Cash goes back out of the drawer that took it: the sale's own register, open today.
        const candidates = sold.filter(
          (sale) => !sale.returned && sale.paidBy !== "other" && sale.day >= addDays(day, -3) && sale.lines.some((line) => line.tracks) && !sale.customerId && openSessions.has(sale.registerId),
        );
        if (candidates.length === 0) return;
        const sale = random.pick(candidates);
        const line = sale.lines.find((entry) => entry.tracks)!;
        const register = registers.find((entry) => entry._id === sale.registerId)!;
        const operator = operatorAt(register._id).operator;
        await returnSale(
          {
            saleId: sale.id,
            lines: [{ saleLineId: line.id, qty: productById.get(line.productId)?.unitId === kilo ? Math.min(line.qty, 0.5) : 1, condition: "sellable" }],
            reason: random.pick(["Changed mind", "Wrong size", "Duplicate purchase", "Gift not needed"]),
            refundMethod: sale.paidBy === "card" ? "card" : "cash",
            requestId: key("ret", day),
            registerSessionId: openSessions.get(register._id) ?? null,
            channel: "pos",
          },
          { operator, audit: auditOf(operator) },
        );
        sale.returned = true;
        summary.returns += 1;
      });
    }

    // ---- The special moments ----------------------------------------------
    const vip = customers.find((customer) => customer.no === 2)!;
    const giftBuyer = customers.find((customer) => customer.no === 5)!;
    const creditReturner = customers.find((customer) => customer.no === 9)!;
    const goodwillCustomer = customers.find((customer) => customer.no === 14)!;
    const office = customers.find((customer) => customer.no === 40)!;
    const ngo = customers.find((customer) => customer.no === 39)!;
    const manager = person("manager");
    const r1 = DEMO_IDS.registers.r1;
    const r2 = DEMO_IDS.registers.r2;
    const k1 = DEMO_IDS.registers.k1;

    if (index === SPECIAL.welcomePoints) {
      push("10:05", "welcome points", async () => {
        await adjustLoyaltyPoints({ customerId: vip._id, points: 150, reason: "Welcome bonus for joining", actor: { id: manager.user._id, name: manager.user.name }, idempotencyKey: key("points", "welcome") });
      });
    }
    if (index === SPECIAL.firstRedeem) {
      push("12:10", "points at the till", async () => {
        const lines = await pickLines(DEMO_IDS.main, 3);
        const exact = await quote(lines, DEMO_IDS.main);
        const points = Math.min(await loyaltyBalance(vip._id), Math.floor((exact * loyalty.maxRedeemPercent) / 100 / loyalty.valuePerPoint));
        if (points < Math.max(1, loyalty.minRedeemPoints)) {
          await sell({ day, registerId: r1, operator: person("cashier").operator, lines, customerId: vip._id, pay: "cash", ref: `${day}-points` });
          return;
        }
        const value = quantizeToCurrency(points * loyalty.valuePerPoint, currency);
        const cash = cashPartOf(exact, value);
        await sell({
          day, registerId: r1, operator: person("cashier").operator, lines, customerId: vip._id, ref: `${day}-points`,
          tenders: [{ kind: "loyalty", amount: value, meta: { points } }, { kind: "cash", amount: cash, tendered: tenderedFor(cash) }],
        });
      });
    }
    if (index === SPECIAL.giftCardsSold) {
      push("11:40", "gift cards sold", async () => {
        const first = await sell({ day, registerId: r1, operator: person("cashier").operator, customerId: giftBuyer._id, lines: [{ productId: giftCardProduct._id, qty: 1, price: 2_000 }], tenders: [{ kind: "card", amount: 2_000 }], ref: `${day}-gc-1` });
        const second = await sell({ day, registerId: k1, operator: person("mallCashier").operator, lines: [{ productId: giftCardProduct._id, qty: 1, price: 1_000 }], tenders: [{ kind: "cash", amount: 1_000, tendered: 1_000 }], ref: `${day}-gc-2` });
        for (const sale of [first, second]) {
          for (const card of takeMintedGiftCards(sale.id)) giftCards.push({ giftCardId: card.giftCardId, code: card.code, amount: card.amount });
        }
        summary.giftCards += 2;
      });
    }
    const redeemGift = (cardIndex: number, amount: number, registerId: string, label: string) => async () => {
      const card = giftCards[cardIndex];
      if (!card) return;
      const register = registers.find((entry) => entry._id === registerId)!;
      const lines = await pickLines(register.locationId, 3);
      if (lines.length === 0) return;
      const exact = await quote(lines, register.locationId);
      const fromCard = Math.min(amount, exact);
      const cash = cashPartOf(exact, fromCard);
      await sell({
        day, registerId, operator: operatorAt(registerId).operator, lines, ref: `${day}-${label}`,
        tenders: [{ kind: "gift_card", amount: fromCard, meta: { code: card.code } }, ...(cash > 0 ? [{ kind: "cash" as const, amount: cash, tendered: tenderedFor(cash) }] : [])],
      });
    };
    if (index === SPECIAL.giftRedeem1) push("13:15", "gift card spent", redeemGift(0, 600, r1, "gc-pay-1"));
    if (index === SPECIAL.giftRedeem2) push("13:25", "gift card spent", redeemGift(1, 400, k1, "gc-pay-2"));
    if (index === SPECIAL.giftRedeem3) push("13:35", "gift card spent", redeemGift(0, 900, r2, "gc-pay-3"));
    if (index === SPECIAL.giftReload) {
      push("12:45", "gift card reloaded", async () => {
        const card = giftCards[0];
        if (!card) return;
        await sell({ day, registerId: r1, operator: person("cashier").operator, customerId: giftBuyer._id, lines: [{ productId: giftCardProduct._id, qty: 1, price: 1_000, giftCard: { reloadCardId: card.giftCardId } }], tenders: [{ kind: "cash", amount: 1_000, tendered: 1_000 }], ref: `${day}-gc-reload` });
      });
    }
    if (index === SPECIAL.deposit) {
      push("15:40", "a deposit", async () => {
        const earbuds = shop.products.find((product) => product.name === "Bluetooth Earbuds")!;
        const bank10k = shop.products.find((product) => product.name === "Power Bank 10000mAh")!;
        const lines = [{ productId: earbuds._id, qty: 1 }, { productId: bank10k._id, qty: 1 }];
        depositSale = await sell({ day, registerId: r1, operator: manager.operator, lines, customerId: giftBuyer._id, deposit: true, tenders: [{ kind: "cash", amount: 1_500, tendered: 1_500 }], ref: `${day}-deposit` });
      });
    }
    if (index === SPECIAL.depositBalance && index > SPECIAL.deposit) {
      push("16:20", "the deposit's balance", async () => {
        const sale = depositSale as SoldRecord | null;
        if (!sale) return;
        const [row] = await db.select({ due: sales.due }).from(sales).where(eq(sales._id, sale.id)).limit(1);
        const due = row?.due ?? 0;
        if (due <= 0) return;
        await collectBalance({ saleId: sale.id, tenders: [{ kind: "card", amount: due }], requestId: key("balance", day), operator: manager.operator, registerSessionId: openSessions.get(r1) ?? null, audit: auditOf(manager.operator) });
      });
    }
    if (index === SPECIAL.storeCreditSale) {
      push("12:30", "a sale to return later", async () => {
        const tee = shop.products.find((product) => product.name === "Classic T-Shirt")!;
        const variant = tee.variants[2]!;
        const shelf = await onHandAt(DEMO_IDS.main);
        if ((shelf.get(levelKey(tee._id, variant._id, DEMO_IDS.main)) ?? 0) < 2) return;
        storeCreditBuy = await sell({ day, registerId: r2, operator: person("cashier").operator, lines: [{ productId: tee._id, variantId: variant._id, qty: 2 }], customerId: creditReturner._id, pay: "card", ref: `${day}-tee` });
      });
    }
    if (index === SPECIAL.storeCreditReturn && index > SPECIAL.storeCreditSale) {
      push("17:10", "refund to store credit", async () => {
        const sale = storeCreditBuy as SoldRecord | null;
        if (!sale) return;
        await returnSale(
          { saleId: sale.id, lines: [{ saleLineId: sale.lines[0]!.id, qty: 1, condition: "sellable" }], reason: "Wrong size", refundMethod: "store_credit", requestId: key("ret", day, "credit"), registerSessionId: openSessions.get(r2) ?? null, channel: "pos" },
          { operator: person("cashier").operator, audit: auditOf(person("cashier").operator) },
        );
        sale.returned = true;
        summary.returns += 1;
      });
    }
    const spendCredit = (customerId: string, registerId: string, label: string) => async () => {
      const balance = await storeCreditBalance(customerId);
      if (!(balance > 0)) return;
      const register = registers.find((entry) => entry._id === registerId)!;
      const lines = await pickLines(register.locationId, 3);
      if (lines.length === 0) return;
      const exact = await quote(lines, register.locationId);
      const credit = Math.min(balance, exact);
      const cash = cashPartOf(exact, credit);
      await sell({
        day, registerId, operator: operatorAt(registerId).operator, lines, customerId, ref: `${day}-${label}`,
        tenders: [{ kind: "store_credit", amount: credit }, ...(cash > 0 ? [{ kind: "cash" as const, amount: cash, tendered: tenderedFor(cash) }] : [])],
      });
    };
    if (index === SPECIAL.storeCreditSpend && index > SPECIAL.storeCreditReturn) push("13:50", "store credit spent", spendCredit(creditReturner._id, r2, "credit-pay"));
    if (index === SPECIAL.goodwill) {
      push("10:30", "goodwill credit", async () => {
        await issueStoreCredit({ customerId: goodwillCustomer._id, amount: 300, source: "goodwill", note: "Sorry for the late special order", locationId: DEMO_IDS.main, actor: { id: manager.user._id, name: manager.user.name }, idempotencyKey: key("goodwill") });
      });
    }
    if (index === SPECIAL.goodwillSpend && index > SPECIAL.goodwill) push("14:05", "goodwill spent", spendCredit(goodwillCustomer._id, r1, "goodwill-pay"));
    if (index === SPECIAL.voided) {
      push("16:40", "a voided sale", async () => {
        const lines = await pickLines(DEMO_IDS.main, 2);
        if (lines.length === 0) return;
        const sale = await sell({ day, registerId: r2, operator: person("cashier").operator, lines, pay: "cash", ref: `${day}-void` });
        sale.returned = true;
        setClockTo(at(day, "16:43"));
        await voidSale({ saleId: sale.id, reason: "Rang up twice", operator: manager.operator, registerSessionId: openSessions.get(r2) ?? null, channel: "pos", audit: auditOf(manager.operator) });
      });
    }

    // The office and the NGO buy on account; the office settles, the NGO pays part.
    if (index % 7 === 2) {
      push("11:50", "office supplies on account", async () => {
        const paper = shop.products.find((product) => product.name === "A4 Paper Ream")!;
        const pens = shop.products.find((product) => product.name === "Ballpoint Pens 10 Pack")!;
        const shelf = await onHandAt(DEMO_IDS.main);
        if ((shelf.get(levelKey(paper._id, null, DEMO_IDS.main)) ?? 0) < 4 || (shelf.get(levelKey(pens._id, null, DEMO_IDS.main)) ?? 0) < 2) return;
        await sell({ day, registerId: r1, operator: manager.operator, customerId: office._id, onCredit: true, lines: [{ productId: paper._id, qty: 4 }, { productId: pens._id, qty: 2 }], ref: `${day}-office` });
      });
    }
    if (index % 7 === 5) {
      push("12:20", "NGO on account", async () => {
        const lines = await pickLines(DEMO_IDS.main, 3);
        if (lines.length === 0) return;
        await sell({ day, registerId: r1, operator: manager.operator, customerId: ngo._id, onCredit: true, exempt: true, lines, ref: `${day}-ngo` });
      });
    }
    if (index === SPECIAL.receipt1 || index === SPECIAL.receipt2) {
      push("15:30", "dues received", async () => {
        // In the order they were written, as MongoDB returned them: the NGO first.
        const owing = await db
          .select({ _id: customersTable._id, due: customersTable.balanceDue })
          .from(customersTable)
          .where(inArray(customersTable._id, [office._id, ngo._id]))
          .orderBy(asc(customersTable._id));
        for (const customer of owing) {
          const due = customer.due;
          if (due <= 0) continue;
          const isOffice = customer._id === office._id;
          await recordCustomerReceipt(
            {
              customerId: customer._id,
              locationId: DEMO_IDS.main,
              method: isOffice ? "bank" : "cash",
              amount: isOffice ? due : Math.round(due / 2),
              reference: isOffice ? "Bank transfer" : null,
              autoAllocate: true,
              requestKey: key("rcpt", day, customer._id.slice(-4)),
            },
            person("accountant").staff,
          );
          summary.customerReceipts += 1;
        }
      });
    }

    for (const step of quotationSteps) if (step.day === index) push(step.hhmm, step.label, step.run);
    // ---- Marketing (CRM P22) ---------------------------------------------
    if (index === SPECIAL.saidNo) {
      // Customers who agreed to SMS offers, and asked at the counter to stop them.
      for (const customer of customers.filter((entry) => entry.offers.sms === "unsubscribed")) {
        push("15:20", `no more SMS offers ${customer.no}`, () => sayNoInShop(customer._id, "sms", { id: person("manager").user._id }));
      }
    }
    if (index === SPECIAL.marketingSetup) {
      push("09:40", "marketing setup", async () => {
        marketingIds = await writeDemoMarketingSetup(shop, marketer, { today, timeZone: tz });
      });
    }
    if (index === SPECIAL.freshCampaign) {
      const campaign = campaignOf("fresh");
      push(campaign.hhmm, `campaign ${campaign.key}`, async () => {
        if (!marketingIds) return;
        freshSent = await sendDemoCampaign(campaign, marketingIds.templates[campaign.template], marketer, { failOneText: true });
        summary.campaigns += 1;
      });
    }
    // The day after the first campaign: someone opens its unsubscribe link.
    if (index === SPECIAL.freshCampaign + 1) {
      push("20:15", "unsubscribe link", async () => {
        for (const customer of customers.filter((entry) => entry.offers.email === "unsubscribed")) {
          if (freshSent?.reached.email.includes(customer._id)) await unsubscribeFromLink(customer._id, "email");
          else await sayNoInShop(customer._id, "email", { id: person("manager").user._id });
        }
      });
    }
    // The Platinum offer goes on the first day from `at` with a few customers PLAT10 is for (by `weekendBy` at the latest).
    if (index >= SPECIAL.weekendFrom && index <= SPECIAL.weekendBy) {
      const campaign = campaignOf("weekend");
      push(campaign.hhmm, `campaign ${campaign.key}`, async () => {
        if (!marketingIds || weekendSent) return;
        const eligible = await customersAtLeast(customers.map((customer) => customer._id), couponThreshold);
        if (eligible.length < 3 && index < SPECIAL.weekendBy) return;
        const sent = await sendDemoCampaign(campaign, marketingIds.templates[campaign.template], marketer);
        weekendSent = { at: index, reached: [...new Set([...sent.reached.sms, ...sent.reached.email])].sort() };
        summary.campaigns += 1;
      });
    }
    // Two of the customers it reached come in on the following days and show PLAT10.
    if (index > SPECIAL.weekendFrom) {
      for (const hhmm of ["12:40", "17:05"]) {
        push(hhmm, "coupon sale", async () => {
          if (!weekendSent || weekendSent.at >= index || couponUsedBy.size >= 2) return;
          const still = await customersAtLeast(weekendSent.reached.filter((id) => !couponUsedBy.has(id)), couponThreshold);
          const customerId = still[0];
          if (!customerId) return;
          const lines = await pickLines(DEMO_IDS.main, 3);
          if (lines.length === 0) return;
          couponUsedBy.add(customerId);
          await sell({ day, registerId: DEMO_IDS.registers.r1, operator: person("cashier").operator, lines, customerId, coupon: plat10, pay: "card", ref: `${day}-coupon-${couponUsedBy.size}` });
          summary.couponSales += 1;
        });
      }
    }

    // ---- The end of the day ----------------------------------------------
    if (!isToday) {
      for (const register of registers) {
        push("18:30", `drop ${register.code}`, async () => {
          const sessionId = openSessions.get(register._id);
          if (!sessionId) return;
          const session = await readRegisterSession(sessionId);
          if (!session) return;
          const totals = await registerSessionTotals(session);
          const float = session.openingFloat ?? 0;
          const spare = Math.floor((totals.expectedCash - float) / 1_000) * 1_000;
          if (spare < 2_000) return;
          await addCashEvent({ sessionId, kind: "out", amount: spare, reason: "Taken to the bank", operator: operatorAt(register._id).operator, requestId: key("drop", register.code, day) });
          drops.set(register.locationId, (drops.get(register.locationId) ?? 0) + spare);
        });
        push("21:00", `close ${register.code}`, async () => {
          const sessionId = openSessions.get(register._id);
          if (!sessionId) return;
          const session = await readRegisterSession(sessionId);
          if (!session) return;
          const totals = await registerSessionTotals(session);
          // A drawer a little short or over now and then: the Z report shows it.
          const variance = index % 9 === 4 && register.code === "R1" ? -20 : index % 11 === 6 && register.code === "K1" ? 10 : 0;
          await closeRegisterSession({
            sessionId,
            counted: { cash: Math.max(0, quantizeToCurrency(totals.expectedCash + variance, currency)) },
            note: variance < 0 ? "Short by a small note" : variance > 0 ? "A customer left change" : undefined,
            operator: operatorAt(register._id).operator,
            requestId: key("close", register.code, day),
          });
          openSessions.delete(register._id);
        });
      }
    }

    // Run the day in time order; today stops before the real now.
    events.sort((a, b) => a.when.getTime() - b.when.getTime());
    for (const event of events) {
      if (event.when.getTime() > stopAt) break;
      setClockTo(event.when);
      try {
        await event.run();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Demo history, ${day} ${event.when.toISOString()} (${event.label}): ${message}`, { cause: error });
      }
    }
    log(`  ${day}: ${sold.filter((sale) => sale.day === day).length} sales`);
  }

  // HRM W3-C: the people's side of the same days, and their pay.
  summary.hr = await writeDemoHr(shop, { days, stopAt });
  log(`  HR: ${summary.hr.employees} people, ${summary.hr.shifts} shifts, ${summary.hr.clockEvents} clock events, ${summary.hr.payRuns} pay runs`);

  const kioskService = shop.products.find((product) => product.kind === "service");
  if (!kioskService) throw new Error("The demo needs a service product for kiosk history");
  await writeDemoKioskHistory({
    shop,
    until: options.until,
    actor: {
      operator: person("owner").operator,
      viewer: saleViewerOfOperator(person("owner").operator),
      sessionUserId: person("owner").operator.id,
      audit: person("owner").staff.audit,
    },
    serviceProductId: kioskService._id,
  });
  summary.sales += 12;
  log("  Kiosk: 20 orders over 14 days (12 handed over, 4 cancelled, 4 expired)");

  // This morning's digests, as the scheduler sends them (N1): low stock per
  // branch, the order that is late, the bills falling due. They go out once
  // the business's clock has passed Settings → Notifications' hour.
  setClockTo(options.until);
  await runNotificationDigests(options.until);

  summary.quotations = quotationsWritten.count;
  return summary;
}

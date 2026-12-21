import { refusalOfBody } from "@/lib/api/refusal";

/**
 * CG3 W3-T6 (D-526): the browser's calls to the memberships routes (`membershipPlans.*`, `memberships.*`,
 * packages/contracts/src/routes/memberships.ts). Written against the contract by hand (decimals arrive as strings) because the
 * generated client's types exist only once `openapi:build` has run with the join's barrel line. Every call goes through the
 * page's `fetch`, which `apiFetch` already wraps (the business, `X-Client`), and answers the envelope's `data` or throws the
 * refusal as `ApiClientError` (`describeApiError`, status 412 for a plan that changed since it was read).
 */

export type PlanKind = "package" | "membership";
export type BenefitKind = "none" | "price_list" | "discount";
export type DiscountScope = "services" | "categories" | "everything";
export type HoldingStateKey = "active" | "ending_soon" | "paused" | "used_up" | "expired" | "cancelled";

export interface PlanItem {
  productId: string;
  variantId: string | null;
  name: string;
  uses: number;
  price: string;
}

export interface MembershipPlan {
  id: string;
  kind: PlanKind;
  name: string;
  description: string | null;
  productId: string | null;
  sku: string | null;
  price: string;
  isOnSale: boolean;
  sellInPortal: boolean;
  version: number;
  items: PlanItem[];
  totalUses: number;
  validMonths: number | null;
  /** Gym & Club fixes (C13, C15). */
  validDays: number | null;
  categoryId: string | null;
  lengthMonths: number | null;
  benefitKind: BenefitKind | null;
  priceListId: string | null;
  priceListName: string | null;
  discountPercent: string | null;
  discountScope: DiscountScope | null;
  discountCategoryIds: string[];
  pointsMultiplier: string;
  remindDaysBefore: number | null;
  fullPrice: string;
  visitPrice: string;
  savingPercent: string;
  holders: number;
  soldCount: number;
  soldThisMonth: string;
  createdAt: string;
  updatedAt: string;
}

export interface HoldingItem {
  productId: string;
  variantId: string | null;
  name: string;
  uses: number;
  used: number;
  left: number;
}

export interface Holding {
  id: string;
  kind: PlanKind;
  planId: string | null;
  planName: string;
  customerId: string;
  customerName: string;
  status: string;
  state: HoldingStateKey;
  startsOn: string;
  endsOn: string | null;
  left: number;
  total: number;
  used: number;
  value: string;
  valueLeft: string;
  saleId: string;
  saleNumber: string;
  locationId: string;
  locationName: string | null;
  boughtAt: string;
  items: HoldingItem[];
  benefits: { benefitKind: BenefitKind; priceListId: string | null; discountPercent: string | null; discountScope: DiscountScope | null; discountCategoryIds: string[]; pointsMultiplier: string } | null;
  savedTotal: string;
  pointsEarned: number;
  visitsThisPeriod: number;
}

export interface HoldingUse {
  id: string;
  at: string;
  kind: "use" | "give_back";
  itemName: string;
  uses: number;
  saleId: string | null;
  saleNumber: string | null;
  appointmentId: string | null;
  byName: string | null;
  leftAfter: number;
}

export interface HoldingEvent {
  id: string;
  at: string;
  kind: "bought" | "used" | "given_back" | "extended" | "paused" | "resumed" | "cancelled" | "expired" | "reminded";
  summary: string;
  reason: string | null;
  byName: string | null;
}

export interface HoldingDetail extends Holding {
  uses: HoldingUse[];
  history: HoldingEvent[];
}

export interface CustomerHolding extends Holding {
  coversItem: boolean;
}

export interface PlanBody {
  kind: PlanKind;
  name: string;
  description?: string | null;
  price: number;
  taxGroupId?: string | null;
  items?: Array<{ productId: string; variantId?: string | null; uses: number }>;
  validMonths?: number | null;
  validDays?: number | null;
  categoryId?: string | null;
  lengthMonths?: number;
  benefitKind?: BenefitKind;
  priceListId?: string | null;
  discountPercent?: number | null;
  discountScope?: DiscountScope | null;
  discountCategoryIds?: string[];
  pointsMultiplier?: number;
  includedItems?: Array<{ productId: string; variantId?: string | null; uses: number }>;
  remindDaysBefore?: number | null;
  isOnSale?: boolean;
  sellInPortal?: boolean;
  version?: number | null;
}

function key(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "") : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

async function call<T>(method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(method === "GET" ? {} : { "idempotency-key": key() }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = (await response.json().catch(() => null)) as { data?: unknown } | null;
  if (!response.ok) throw refusalOfBody(payload, response);
  return (payload && typeof payload === "object" && "data" in payload ? payload.data : payload) as T;
}

const query = (values: Record<string, string | number | boolean | undefined | null>) => {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) if (value !== undefined && value !== null && value !== "") search.set(name, String(value));
  const text = search.toString();
  return text ? `?${text}` : "";
};

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export const listPlans = (filters: { kind?: PlanKind; status?: "on_sale" | "off_sale"; search?: string; cursor?: string }) =>
  call<Page<MembershipPlan>>("GET", `/api/membership-plans${query({ ...filters, limit: 200 })}`);
export const getPlan = (id: string) => call<MembershipPlan>("GET", `/api/membership-plans/${id}`);
export const createPlan = (body: PlanBody) => call<MembershipPlan>("POST", "/api/membership-plans", body);
export const updatePlan = (id: string, body: PlanBody) => call<MembershipPlan>("PUT", `/api/membership-plans/${id}`, body);
export const setPlanSale = (id: string, body: { isOnSale?: boolean; sellInPortal?: boolean; version?: number | null }) => call<MembershipPlan>("POST", `/api/membership-plans/${id}/sale`, body);

export const listHoldings = (filters: { tab: "holders" | "ending_soon"; kind?: PlanKind; status?: string; search?: string; planId?: string; customerId?: string; cursor?: string }) =>
  call<Page<Holding> & { endingSoon: number }>("GET", `/api/memberships/holdings${query({ ...filters, limit: 200 })}`);
export const getHolding = (id: string) => call<HoldingDetail>("GET", `/api/memberships/holdings/${id}`);
export const extendHolding = (id: string, body: { endsOn?: string | null; days?: number | null; reason: string }) => call<HoldingDetail>("POST", `/api/memberships/holdings/${id}/extend`, body);
export const pauseHolding = (id: string, body: { until?: string | null; reason?: string | null } = {}) => call<HoldingDetail>("POST", `/api/memberships/holdings/${id}/pause`, body);
export const resumeHolding = (id: string) => call<HoldingDetail>("POST", `/api/memberships/holdings/${id}/resume`, {});
export const cancelHolding = (id: string, body: { reason: string; refunded?: boolean }) => call<HoldingDetail>("POST", `/api/memberships/holdings/${id}/cancel`, body);
/** P3D (D-672): what "Send reminder" did: the reminders queued, and the holdings skipped by why. */
export interface RemindResult {
  marked: number;
  queued: number;
  skipped: { noContact: number; switchedOff: number; remindedToday: number; notActive: number };
}
export const remindHoldings = (ids: string[]) => call<RemindResult>("POST", "/api/memberships/holdings/remind", { ids });
export const customerHoldings = (customerId: string, filters: { productId?: string; variantId?: string | null; uses?: number; includeEnded?: boolean } = {}) =>
  call<{ holdings: CustomerHolding[] }>("GET", `/api/customers/${customerId}/memberships${query({ productId: filters.productId, variantId: filters.variantId ?? undefined, uses: filters.uses, includeEnded: filters.includeEnded ? "true" : undefined })}`);

/** The price lists a membership may be priced from (`priceLists.list`, `price_lists.view`). */
export const listPriceListOptions = () => call<Page<{ id: string; name: string; kind: string; currency: string; status: string }>>("GET", `/api/price-lists${query({ limit: 200, tab: "active" })}`);

import { ApiClientError, apiClient } from "@/lib/api/client";
import type {
  ContractBody,
  restaurantFloorsCreateContract,
  restaurantFloorsLayoutContract,
  restaurantFloorsUpdateContract,
  restaurantModifierGroupProductsContract,
  restaurantModifierGroupsCreateContract,
  restaurantSectionsCreateContract,
  restaurantSectionsUpdateContract,
  restaurantStationsCreateContract,
  restaurantStationsUpdateContract,
  restaurantTablesCreateContract,
  restaurantTablesUpdateContract,
  restaurantTabsAddContract,
  restaurantTabsBillContract,
  restaurantTabsCancelContract,
  restaurantTabsOpenContract,
  restaurantTabsSendContract,
  restaurantTabsSplitContract,
  restaurantTabsTakeOverContract,
  restaurantTabsTransferContract,
  restaurantTabsVoidContract,
} from "./contracts";
import type { FloorPlan, FloorView, TableView } from "./floor-plan";
import { TAB_REGISTER_HEADER } from "./register-header";
import type { BranchChangesView, SoldOut, TabOrderView, TabWithLinesView, TabSummaryView } from "./restaurant-view";
import type { ModifierGroupCandidate, ModifierGroupListItem, ModifierGroupProductsResult, ModifierGroupView } from "./modifiers";
import type { RestaurantSetupStatus } from "./setup-status";
import type { SectionView } from "./sections";
import type { TabBill } from "./tab-bill";
import { TAB_OWNED_ELSEWHERE } from "./tab-refusals";
import type { KitchenSetup, StationView } from "./stations";

/**
 * What the back office's restaurant set-up screens ask of the routes under `/api/restaurant` (W3-T3), in one place: a
 * path is spelled here and nowhere else, and each body and query is typed by its contract, so a screen cannot send what
 * a route does not take. The answers are the services' views (lib/restaurant/*). Client-safe: the contracts are
 * imported for their types only, so zod stays out of the browser bundle.
 */

const BASE = "/api/restaurant";

/** A list route's page: `?limit=&cursor=`, `nextCursor` null on the last. */
export interface RestaurantPage<T> {
  items: T[];
  nextCursor: string | null;
}

export const restaurantApi = {
  /** A branch's floors with their tables and sections, switched-off ones too (the set-up screens). */
  floorPlan: (locationId: string) => apiClient.get<FloorPlan>(`${BASE}/floors`, { query: { locationId, includeInactive: "true" } }),
  createFloor: (body: ContractBody<typeof restaurantFloorsCreateContract>) => apiClient.post<FloorView>(`${BASE}/floors`, body),
  updateFloor: (id: string, body: ContractBody<typeof restaurantFloorsUpdateContract>) => apiClient.patch<FloorView>(`${BASE}/floors/${id}`, body),
  saveLayout: (id: string, body: ContractBody<typeof restaurantFloorsLayoutContract>) => apiClient.put<FloorView>(`${BASE}/floors/${id}/layout`, body),

  createTable: (body: ContractBody<typeof restaurantTablesCreateContract>) => apiClient.post<TableView>(`${BASE}/tables`, body),
  updateTable: (id: string, body: ContractBody<typeof restaurantTablesUpdateContract>) => apiClient.patch<TableView>(`${BASE}/tables/${id}`, body),

  createSection: (body: ContractBody<typeof restaurantSectionsCreateContract>) => apiClient.post<SectionView>(`${BASE}/sections`, body),
  updateSection: (id: string, body: ContractBody<typeof restaurantSectionsUpdateContract>) => apiClient.patch<SectionView>(`${BASE}/sections/${id}`, body),

  /** A branch's stations with their categories, switched-off ones too. */
  kitchenSetup: (locationId: string) => apiClient.get<KitchenSetup>(`${BASE}/stations`, { query: { locationId, includeInactive: "true" } }),
  createStation: (body: ContractBody<typeof restaurantStationsCreateContract>) => apiClient.post<StationView>(`${BASE}/stations`, body),
  updateStation: (id: string, body: ContractBody<typeof restaurantStationsUpdateContract>) => apiClient.patch<StationView>(`${BASE}/stations/${id}`, body),

  modifierGroups: (query: { limit: number; cursor?: string | null }) =>
    apiClient.get<RestaurantPage<ModifierGroupListItem>>(`${BASE}/modifiers`, { query: { limit: query.limit, cursor: query.cursor } }),
  createModifierGroup: (body: ContractBody<typeof restaurantModifierGroupsCreateContract>) => apiClient.post<ModifierGroupView>(`${BASE}/modifiers`, body),
  updateModifierGroup: (id: string, body: ContractBody<typeof restaurantModifierGroupsCreateContract>) => apiClient.put<ModifierGroupView>(`${BASE}/modifiers/${id}`, body),
  /** The items a group can go on: one page (`GET /api/restaurant/modifiers/:id/products`). */
  modifierGroupItems: (id: string, query: { limit: number; cursor?: string; categoryId?: string; search?: string }) =>
    apiClient.get<RestaurantPage<ModifierGroupCandidate>>(`${BASE}/modifiers/${id}/products`, { query }),
  setModifierGroupItems: (id: string, body: ContractBody<typeof restaurantModifierGroupProductsContract>) =>
    apiClient.post<ModifierGroupProductsResult>(`${BASE}/modifiers/${id}/products`, body),

  setupStatus: () => apiClient.get<RestaurantSetupStatus>(`${BASE}/setup`),

  /** The floors a till offers: a branch's switched-on floors with their switched-on tables (the Tables screen and the board). */
  tillFloorPlan: (locationId: string, signal?: AbortSignal) => apiClient.get<FloorPlan>(`${BASE}/floors`, { query: { locationId }, signal }),
  /** One page of a branch's open tabs, oldest first. */
  openTabs: (locationId: string, cursor?: string | null, signal?: AbortSignal) => apiClient.get<RestaurantPage<TabSummaryView>>(`${BASE}/tabs`, { query: { locationId, limit: OPEN_TABS_PAGE, cursor }, signal }),
  /** The branch's change counter (D6): `changed` says whether it moved past `since` (true without one). */
  changes: (locationId: string, since: number | null, signal?: AbortSignal) => apiClient.get<BranchChangesView>(`${BASE}/changes`, { query: { locationId, since }, signal }),
  /** The table's "needs clearing" mark goes; the till names its register, as every floor write does. */
  clearTable: (tableId: string, registerId: string | null) => apiClient.post<TableView>(`${BASE}/tables/${tableId}/clear`, undefined, { headers: registerHeaders(registerId) }),
  /** One tab with its lines: what the ready food's tickets are read from. */
  tab: (tabId: string) => apiClient.get<TabWithLinesView>(`${BASE}/tabs/${tabId}`),
  /** A kitchen ticket ready at the pass, marked served. */
  serveTicket: (ticketId: string, registerId: string | null) => apiClient.post<unknown>(`${BASE}/kitchen/tickets/${ticketId}/move`, { status: "served" }, { headers: registerHeaders(registerId) }),

  // The till's order (W5-T1): a tab opened, its items added and sent, moved and split, read with every line. Each write
  // names the till (the tab-owner rule) and the version it read (409 when the tab moved on).
  /** One tab with every line, as the order works on it. It gives up after `TILL_ORDER_TIMEOUT_MS`, as the order's writes do. */
  tabOrder: (tabId: string) => apiClient.get<TabOrderView>(`${BASE}/tabs/${tabId}`, { timeoutMs: TILL_ORDER_TIMEOUT_MS }),
  openTab: (body: ContractBody<typeof restaurantTabsOpenContract>, registerId: string) => apiClient.post<TabOrderView>(`${BASE}/tabs`, body, { headers: registerHeaders(registerId) }),
  addTabLines: (tabId: string, body: ContractBody<typeof restaurantTabsAddContract>, registerId: string) =>
    apiClient.post<TabOrderView>(`${BASE}/tabs/${tabId}/lines`, body, { headers: registerHeaders(registerId), timeoutMs: TILL_ORDER_TIMEOUT_MS }),
  sendTab: (tabId: string, body: ContractBody<typeof restaurantTabsSendContract>, registerId: string) =>
    apiClient.post<{ tab: TabOrderView; replayed: boolean }>(`${BASE}/tabs/${tabId}/send`, body, { headers: registerHeaders(registerId), timeoutMs: TILL_ORDER_TIMEOUT_MS }),
  /**
   * Items taken off the order, whole or some of a line (RC-2). One not yet sent is simply void; a sent one needs a reason and
   * `pos.void` or a colleague's PIN (`approval`; 403 APPROVAL_REQUIRED without) and the kitchen gets a void slip.
   */
  voidTabLines: (tabId: string, body: ContractBody<typeof restaurantTabsVoidContract>, registerId: string) =>
    apiClient.post<{ tab: TabOrderView }>(`${BASE}/tabs/${tabId}/void`, body, { headers: registerHeaders(registerId), timeoutMs: TILL_ORDER_TIMEOUT_MS }),
  /** Split by moving lines (PLAN D2): the lines picked leave for a new tab; both tabs answer. */
  splitTab: (tabId: string, body: ContractBody<typeof restaurantTabsSplitContract>, registerId: string) =>
    apiClient.post<{ from: TabOrderView; to: TabOrderView }>(`${BASE}/tabs/${tabId}/split`, body, { headers: registerHeaders(registerId) }),
  /** The tab moves to another table (or to none). */
  transferTab: (tabId: string, body: ContractBody<typeof restaurantTabsTransferContract>, registerId: string) =>
    apiClient.post<TabOrderView>(`${BASE}/tabs/${tabId}/transfer`, body, { headers: registerHeaders(registerId) }),
  /** A cancel names the till it comes from; from the back office (no till) it is a manager's, over the till that owns the tab. */
  cancelTab: (tabId: string, body: ContractBody<typeof restaurantTabsCancelContract>, registerId: string | null) =>
    apiClient.post<{ tab: TabOrderView }>(`${BASE}/tabs/${tabId}/cancel`, body, { headers: registerHeaders(registerId) }),
  /**
   * The tab changes hands: a till takes it to its own register (it names itself in the header); a manager at no till
   * names the register in the body.
   */
  takeOverTab: (tabId: string, body: ContractBody<typeof restaurantTabsTakeOverContract>, registerId: string | null) =>
    apiClient.post<TabOrderView>(`${BASE}/tabs/${tabId}/take-over`, body, { headers: registerHeaders(registerId) }),
  /** What the tab's sale will charge (the sale's own pricing and checks): the review's figures and the payment's total. */
  tabBill: (tabId: string, body: ContractBody<typeof restaurantTabsBillContract>, signal?: AbortSignal, timeoutMs: number = TILL_ORDER_TIMEOUT_MS) =>
    apiClient.post<TabBill>(`${BASE}/tabs/${tabId}/bill`, body, { signal, timeoutMs }),
  /** The items sold out at a branch now (one page: a branch marks a few at a time). Readable at any till (`pos.access`). */
  soldOut: (locationId: string, signal?: AbortSignal) => apiClient.get<RestaurantPage<SoldOut>>(`${BASE}/kitchen/sold-out`, { query: { locationId, limit: SOLD_OUT_PAGE }, signal }),
};

/** A tab write refused because another register owns the tab (409 TAB_OWNED_ELSEWHERE): that register. Null for any other failure. */
export function tabOwnerOfRefusal(error: unknown): { registerId: string | null } | null {
  if (!(error instanceof ApiClientError) || error.code !== TAB_OWNED_ELSEWHERE) return null;
  const owner = error.details?.ownerRegisterId;
  return { registerId: typeof owner === "string" ? owner : null };
}

/**
 * A till takes a tab over to its own register, at the version the tab has now: the till's own read may be behind the
 * owner's writes, and a take-over is checked against the version sent. Answers the tab as it stands once taken (read in
 * the take-over's own transaction), which is what the till then works on. Who may is the server's rule (`takeOverTab`).
 */
export async function takeOverAtTill(tabId: string, registerId: string): Promise<TabOrderView> {
  const now = await restaurantApi.tabOrder(tabId);
  return restaurantApi.takeOverTab(tabId, { version: now.version }, registerId);
}

/**
 * How long the till waits for an answer about the order it is working on (its read, its bill, an add, a send) before it
 * gives up: a server that never answers must not leave Send spinning or the review without a total and without a way to
 * ask again. An add or a send that gave up may still have landed, so the hook settles it under its own key first
 * (components/pos/restaurant/use-tab-order.ts).
 */
export const TILL_ORDER_TIMEOUT_MS = 10_000;

/** The most sold-out marks one read takes: more than a branch marks in a day. */
const SOLD_OUT_PAGE = 200;

/** A tab page as the floor reads it: the most the route gives at once. */
const OPEN_TABS_PAGE = 200;

/** A write from a till names its register (`X-Register-Id`, the tab-owner rule); a write from no till names none. */
function registerHeaders(registerId: string | null): Record<string, string> | undefined {
  return registerId ? { [TAB_REGISTER_HEADER]: registerId } : undefined;
}

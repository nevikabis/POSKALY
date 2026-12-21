import { apiClient } from "@/lib/api/client";
import type { ContractBody } from "./contracts";
import type {
  restaurantTabGroupsPayContract,
  restaurantTabsPayPartContract,
  restaurantTabsSeatsContract,
  restaurantTipsPayoutsCreateContract,
} from "./contracts";
import { TAB_REGISTER_HEADER } from "./register-header";
import type { TabGroupBill, TabPartsView, PayTabPartResult, SeatBillsView } from "./tab-parts";
import type { TipPayoutView, TipsByStaffRow } from "./tips";
import type { TabOrderView } from "./restaurant-view";

/**
 * rst-t3: the till's and the back office's calls for tips, the service charge's waiver and the bill split (types only
 * from the services, so nothing server-side reaches the browser).
 */

const BASE = "/api/restaurant";
const headers = (registerId: string | null) => (registerId ? { [TAB_REGISTER_HEADER]: registerId } : undefined);

export type TipsReport = { rows: TipsByStaffRow[]; totals: { earned: number; paid: number; owed: number }; currency: string };

export const rstT3Api = {
  waiveServiceCharge: (tabId: string, body: { version: number; waived: boolean }, registerId: string | null) =>
    apiClient.post<TabOrderView>(`${BASE}/tabs/${tabId}/service-charge`, body, { headers: headers(registerId) }),
  parts: (tabId: string, signal?: AbortSignal) => apiClient.get<TabPartsView>(`${BASE}/tabs/${tabId}/parts`, { signal }),
  payPart: (tabId: string, body: ContractBody<typeof restaurantTabsPayPartContract>, registerId: string) =>
    apiClient.post<Omit<PayTabPartResult, "tab"> & { tab: TabOrderView }>(`${BASE}/tabs/${tabId}/parts`, body, { headers: headers(registerId) }),
  voidPart: (tabId: string, partId: string, body: { version: number; reason: string }, registerId: string) =>
    apiClient.post<{ parts: TabPartsView; tab: TabOrderView }>(`${BASE}/tabs/${tabId}/parts/${partId}/void`, body, { headers: headers(registerId) }),
  setSeats: (tabId: string, body: ContractBody<typeof restaurantTabsSeatsContract>, registerId: string) =>
    apiClient.post<TabOrderView>(`${BASE}/tabs/${tabId}/seats`, body, { headers: headers(registerId) }),
  seatBills: (tabId: string, sharedSeats?: number[]) =>
    apiClient.get<SeatBillsView>(`${BASE}/tabs/${tabId}/seat-bills`, sharedSeats?.length ? { query: { sharedSeats: sharedSeats.join(",") } } : undefined),
  groupBill: (tabIds: string[]) => apiClient.get<TabGroupBill>(`${BASE}/tab-groups/bill`, { query: { tabIds: tabIds.join(",") } }),
  payGroup: (body: ContractBody<typeof restaurantTabGroupsPayContract>, registerId: string) =>
    apiClient.post<{ sales: Array<{ tabId: string; saleId: string; number: string; total: number }>; change: number }>(`${BASE}/tab-groups/pay`, body, { headers: headers(registerId) }),
  tipsReport: (query: { from?: string; to?: string; locationId?: string }) => apiClient.get<TipsReport>(`${BASE}/tips/report`, { query }),
  tipsOwed: () => apiClient.get<{ rows: TipsByStaffRow[]; currency: string }>(`${BASE}/tips/owed`),
  tipPayouts: (staffId?: string) => apiClient.get<{ payouts: TipPayoutView[] }>(`${BASE}/tips/payouts`, staffId ? { query: { staffId } } : undefined),
  payTips: (body: ContractBody<typeof restaurantTipsPayoutsCreateContract>) =>
    apiClient.post<{ payout: TipPayoutView; replayed: boolean; owed: number }>(`${BASE}/tips/payouts`, body),
  voidTipPayout: (id: string, reason: string) => apiClient.post<{ payout: TipPayoutView; replayed: boolean; cashBack: "drawer" | "branch" }>(`${BASE}/tips/payouts/${id}/void`, { reason }),
};

export const newRequestKey = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

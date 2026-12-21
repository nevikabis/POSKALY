import { apiFetch } from "@/lib/api/fetch";
import { readDeviceRegister } from "@/lib/pos/register-device";
import { hGet, hPost, hPut, type DeskTender } from "@/lib/hotel/hotel-api";

/**
 * HC lane B (D-811): the hotel bill's calls (packages/contracts/src/routes/hotel-billing.ts) and the desk's drawer: the bill's
 * preview before it is confirmed, the service charge and the folio tax map (read only: the platform writes it), the bill's
 * corrections after it was made, and the register session open at this device (`GET /api/pos/registers/session`), which a
 * deposit, a folio payment and a refund go into (HC-03).
 */

export const SERVICE_CHARGE_SCOPES = ["off", "room", "fnb", "both"] as const;
export type ServiceChargeScope = (typeof SERVICE_CHARGE_SCOPES)[number];
export const FOLIO_TAX_KEYS = ["room_night", "early_check_in", "late_check_out", "extra", "fnb", "damage", "adjustment", "service_charge"] as const;
export type FolioTaxKey = (typeof FOLIO_TAX_KEYS)[number];

export interface HotelBilling {
  folioTaxGroups: Record<string, string>;
  serviceChargePercent: string;
  serviceChargeOn: ServiceChargeScope;
  taxMap: Array<{ key: FolioTaxKey; groupId: string | null; groupName: string | null }>;
}

export interface FolioBillPreview {
  folioId: string;
  folioNumber: string;
  version: number;
  status: "open" | "billed" | "closed";
  currency: string;
  lines: Array<{ lineId: string | null; kind: string; label: string; qty: string; price: string; amount: string; tax: string; taxGroup: string | null; taxGroupName: string | null }>;
  serviceCharge: { percent: string; on: ServiceChargeScope; base: string; amount: string } | null;
  subtotal: string;
  discount: string;
  tax: string;
  total: string;
  pricesIncludeTax: boolean;
  roomCharges: Array<{ saleNumber: string | null; amount: string }>;
  billedBefore: string;
  paid: string;
  deposits: string;
  balance: string;
}

export interface BillCorrection {
  id: string;
  kind: "credit_note" | "supplemental";
  folioId: string;
  originalSaleId: string;
  originalSaleNumber: string | null;
  documentId: string;
  documentNumber: string | null;
  amount: string;
  reason: string;
  createdAt: string;
}

export type FolioDiscountBody = { type: "amount" | "percent"; value: string; reason: string | null } | null;

export const readFolioTaxGroups = () => hGet<{ groups: Array<{ id: string; name: string }> }>("/billing/tax-groups");
export const saveFolioTaxMap = (map: Partial<Record<FolioTaxKey, string | null>>) => hPut<HotelBilling>("/billing/tax-map", { map });
export const readHotelBilling = () => hGet<HotelBilling>("/billing");
export const saveServiceCharge = (body: { serviceChargePercent?: string; serviceChargeOn?: ServiceChargeScope }) => hPut<HotelBilling>("/billing/service-charge", body);
export const previewFolioBill = (folioId: string, discount: FolioDiscountBody) => hPost<FolioBillPreview>(`/folios/${folioId}/preview`, { discount });
export const issueCreditNote = (folioId: string, body: { saleId: string; amount: string; reason: string; refundMethod: DeskTender | "store_credit"; refundReference?: string | null; registerSessionId?: string | null; requestKey: string }) =>
  hPost<BillCorrection>(`/folios/${folioId}/credit-notes`, body);
export const issueSupplementalInvoice = (
  folioId: string,
  body: {
    lines: Array<{ kind: "extra" | "damage" | "adjustment" | "fnb"; description: string; quantity?: string; unitPrice: string }>;
    reason: string;
    payments?: Array<{ method: DeskTender; amount: string; reference?: string | null }>;
    payMethod?: DeskTender;
    onAccount?: boolean;
    registerSessionId?: string | null;
    registerId?: string | null;
    requestKey: string;
  },
) => hPost<BillCorrection>(`/folios/${folioId}/supplemental-invoices`, body);

/** The drawer open at this device: its register (what this browser knows) and its open session, or none. */
export interface DeskDrawer {
  registerId: string;
  sessionId: string;
  number: string;
}

export async function readDeskDrawer(): Promise<DeskDrawer | null> {
  const registerId = readDeviceRegister();
  if (!registerId) return null;
  // B1 (hotel QA 10 Dec): posify's till route (`app/api/pos/registers/session`), not posmic's `/api/v1/…` (a 404 here, so every
  // desk payment went in without a drawer).
  const response = await apiFetch(`/api/pos/registers/session?registerId=${encodeURIComponent(registerId)}`, { method: "GET" });
  if (!response.ok) return null;
  const json = (await response.json().catch(() => null)) as { data?: unknown } | null;
  const session = (json && typeof json === "object" && "data" in json ? json.data : json) as { _id?: string; id?: string; number?: string; status?: string } | null;
  const sessionId = session?._id ?? session?.id;
  if (!session || !sessionId || (session.status && session.status !== "open")) return null;
  return { registerId, sessionId, number: session.number ?? "" };
}

/** What a money write sends of the drawer: the session and the register, or none with the reason (HC-03). */
export function drawerBody(drawer: DeskDrawer | null, withoutDrawerReason: string): { registerSessionId: string | null; registerId: string | null; withoutDrawerReason: string | null } {
  if (drawer) return { registerSessionId: drawer.sessionId, registerId: drawer.registerId, withoutDrawerReason: null };
  return { registerSessionId: null, registerId: null, withoutDrawerReason: withoutDrawerReason.trim() || null };
}

import "server-only";

import { eq } from "drizzle-orm";
import "@/lib/sales/tender-modules";
import { storedId, withoutNulls } from "@/lib/catalog/db-helpers";
import { listRecentCustomersForTill } from "@/lib/customers/customer-search";
import type { CustomerSaleView } from "@/lib/customers/customer-types";
import { tillReceiptTemplate } from "@/lib/invoice-templates/print-kit";
import type { TillReceiptTemplate } from "@/lib/invoice-templates/till-receipt";
import { db } from "@/lib/pg/client";
import { locations } from "@/lib/pg/schema";
import type { PosOperator } from "@/lib/pos/operator";
import type { POSPromotionsCatalog } from "@/lib/pos/offline-catalog";
import type { POSCustomer } from "@/lib/pos/pos-types";
import { loadTillRegister } from "@/lib/pos/register-session";
import { listTenderKinds } from "@/lib/sales/tenders";
import { readPosQuickKeys } from "@/lib/settings/pos-quick-keys";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { resolveReceiptTemplate, type ReceiptTemplate } from "@/lib/settings/sections/receipt";
import { normalizeTenderSettings } from "@/lib/settings/sections/tenders";
import { issueOfflinePass } from "@/lib/pos/offline-pass-registry";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { loadTaxTables, snapshotTaxTables, type TaxTablesSnapshot } from "@/lib/tax/tax-data";
import { tillStylists, type TillStylist } from "@/lib/pos/till-providers";

/**
 * Everything but the products the till needs to sell offline, in one read
 * (D-E13's snapshot): the tax tables, the selling settings, the receipt
 * template for this branch, the registered tender kinds, the quick keys and
 * the most recent customers. The products come paged from
 * `/api/pos/offline-catalog`; together they are the IndexedDB snapshot.
 */
export interface POSSnapshot {
  savedAt: string;
  register: { id: string; name: string; code: string; receiptPrefix?: string; printerProfile?: string; drawerKick: boolean };
  branch: { id: string; name: string; code: string };
  tax: TaxTablesSnapshot;
  settings: {
    currency: string;
    locale: string;
    pos: ReturnType<typeof normalizePosSettings>;
    tenders: ReturnType<typeof normalizeTenderSettings>;
  };
  receipt: ReceiptTemplate;
  /**
   * The receipt default (Invoice templates) with its words; null prints the
   * standard receipt (D-P02). Absent from a snapshot saved before it existed.
   */
  receiptTemplate?: TillReceiptTemplate | null;
  tenderKinds: ReturnType<typeof listTenderKinds>;
  quickKeys: string[];
  customers: POSCustomer[];
  /**
   * CRM 2 P39: the automatic offers, from the offline catalogue's first page
   * (hooks/use-pos-offline.ts keeps them here, so they are saved with the rest).
   * Absent while promotions are switched off.
   */
  promotions?: POSPromotionsCatalog | null;
  /**
   * The server's pass for this register and the person at it (lib/pos/offline-pass.ts): the sales the
   * till queues offline carry it. Absent from a snapshot saved before it existed.
   */
  offlinePass?: string;
  /**
   * The branch's bookable staff, for a service line's "Stylist" picker (offline too). Absent: the appointments module off
   * (every other business type's till), nobody bookable at the branch, or an older snapshot.
   */
  stylists?: TillStylist[];
}

export function toPOSCustomer(customer: CustomerSaleView): POSCustomer {
  return {
    _id: customer.id,
    name: customer.name,
    ...(customer.phone ? { phone: customer.phone } : {}),
    ...(customer.email ? { email: customer.email } : {}),
    ...(customer.taxId ? { taxId: customer.taxId } : {}),
    taxExempt: customer.taxExempt,
    ...(customer.taxExemptUntil ? { taxExemptUntil: customer.taxExemptUntil } : {}),
    // Their group's pricing travels with them: an offline till prices for them as the server will.
    ...(customer.groupId
      ? {
          groupId: customer.groupId,
          groupName: customer.groupName,
          groupDiscountPercent: customer.groupDiscountPercent,
          ...(customer.groupColour ? { groupColour: customer.groupColour } : {}),
        }
      : {}),
    // CRM P6: the chip's tier badge works offline too.
    ...(customer.tier ? { tier: customer.tier } : {}),
    // CRM 2 P33: and the chip's "points expire" line.
    ...(customer.pointsExpireAt ? { pointsExpireAt: customer.pointsExpireAt } : {}),
    creditLimit: customer.creditLimit,
    due: customer.balances.due,
    storeCredit: customer.balances.storeCredit,
    loyaltyPoints: customer.balances.loyaltyPoints,
  };
}

export async function buildPOSSnapshot(registerId: string, operator: PosOperator): Promise<POSSnapshot> {
  const { register, locationId } = await loadTillRegister(registerId, operator);
  const [settings, tables, branch, quickKeys, customers, receiptTemplate] = await Promise.all([
    getSettingsLean(),
    loadTaxTables(),
    // The branch's own receipt words; a field never set is left out, as the lean read gave it.
    db
      .select({
        name: locations.name,
        code: locations.code,
        address: locations.address,
        phone: locations.phone,
        email: locations.email,
        receiptHeader: locations.receiptHeader,
        receiptFooter: locations.receiptFooter,
        taxRegistrationNumber: locations.taxRegistrationNumber,
      })
      .from(locations)
      .where(eq(locations._id, storedId(String(locationId))))
      .limit(1)
      .then(([row]) => (row ? withoutNulls(row) : null)),
    readPosQuickKeys(),
    listRecentCustomersForTill(500),
    tillReceiptTemplate(),
  ]);
  // Who a service line can name as its stylist; none without the appointments module.
  const stylists = await tillStylists(String(locationId));
  return {
    savedAt: new Date().toISOString(),
    register: {
      id: String(register._id),
      name: register.name,
      code: register.code,
      ...(register.receiptPrefix ? { receiptPrefix: register.receiptPrefix } : {}),
      ...(register.printerProfile ? { printerProfile: register.printerProfile } : {}),
      drawerKick: register.drawerKick !== false,
    },
    branch: { id: locationId, name: branch?.name ?? "", code: branch?.code ?? "" },
    tax: snapshotTaxTables(tables),
    settings: {
      currency: settings.general?.defaultCurrency || "USD",
      locale: settings.general?.defaultLanguage || "en",
      pos: normalizePosSettings(settings.pos),
      tenders: normalizeTenderSettings(settings.tenders),
    },
    receipt: resolveReceiptTemplate(settings, branch),
    receiptTemplate,
    tenderKinds: listTenderKinds(),
    quickKeys,
    customers: customers.map(toPOSCustomer),
    ...(stylists.length > 0 ? { stylists } : {}),
    offlinePass: await issueOfflinePass(String(register._id), operator.id),
  };
}

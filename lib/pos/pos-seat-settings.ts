import "server-only";

import { cookies } from "next/headers";
import { hasPermission } from "@/lib/access/permissions";
import { isEmailDeliveryConfigured } from "@/lib/email/email";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { isSmsReady } from "@/lib/sms/sms-verification";
import { resolvePosOperator, type SessionUserLike } from "@/lib/pos/operator";
import { tillLimitsAt } from "@/lib/pos/manager-approval";
import { type ISettingsData } from "@/lib/settings/settings-types";
import { taxExemptPermission } from "@/lib/tax/sale-tax";
import { readTaxSettings } from "@/lib/tax/tax-settings";

/**
 * What one register seat may do, beside the business-wide POS settings
 * (ported from main-app's pos-seat-settings). These depend on who is working
 * the till — the colleague switched in with their PIN when there is one —
 * or on server-only facts the browser cannot read (whether email and SMS are
 * set up). T1's POS page spreads this into the till's settings, so a reload
 * keeps the till the switched-in cashier's.
 *
 * Every flag here only stops the till offering what the server would refuse:
 * each POS write route checks the same permission on `resolvePosOperator`.
 */
export async function posSeatSettings(
  user: SessionUserLike,
  settings: Pick<ISettingsData, "email" | "sms" | "pos"> & Partial<Pick<ISettingsData, "tax">>,
) {
  const operator = await resolvePosOperator(user, await cookies());
  const pos = normalizePosSettings(settings.pos);
  const may = (key: string) => hasPermission(operator.permissions, key);
  // Roles review 11: the role's own limits (its main role's here; the till reads its branch's at the register).
  const tillLimits = await tillLimitsAt(operator, null, pos);
  return {
    tillLimits,
    cashierId: operator.id,
    cashierName: operator.name || undefined,
    cashierSwitched: operator.switched,
    canApplyDiscounts: may("pos.discount"),
    /** Combo P12: a sale discount reaches combos, and a combo line may take one (with `pos.discount` and its limit). */
    canDiscountCombos: may("pos.combo_discount"),
    /** G6: may sell tax-free on request — whoever may discount, or `pos.tax_exempt` when Settings → Tax asks for it. */
    canSellTaxFree: may(taxExemptPermission(readTaxSettings(settings.tax).exemptPermission)),
    /** The largest discount as a share; 0 for a seat that may not discount. */
    discountCapPercent: may("pos.discount") ? tillLimits.discountPercent : 0,
    canOverridePrice: may("pos.price_override"),
    canVoid: may("pos.void"),
    canReturn: may("pos.return"),
    canSellOnCredit: may("pos.credit_sale"),
    /** G11: may take stock from an expired batch when nothing else is left ("sell anyway"). */
    canSellExpired: may("pos.sell_expired"),
    canMoveCash: may("pos.cash_in_out"),
    canOpenRegister: may("pos.open_register"),
    canCloseRegister: may("pos.close_register"),
    /** Shift R4: a blind close hides what the drawer should hold from seats that may not see it. */
    canSeeExpectedCash: !pos.blindClose || may("pos.view_expected_cash"),
    canApproveVariance: may("pos.approve_variance"),
    /** docs/QUOTATION_PLAN.md P16: a quotation made into a sale at the till. */
    canConvertQuotations: may("quotations.convert") && may("sales.create"),
    /** v1.1 (W5-T1): takes tables' orders at the till (`restaurant.tables`): the Tables screen, a tab's items and its payment. */
    canTakeTables: may("restaurant.tables"),
    /** Whether the till may offer to send the receipt each way: switched on AND set up (a text: a verified sender, N1). */
    receiptChannels: {
      email: pos.receiptSending.email && isEmailDeliveryConfigured(settings as ISettingsData),
      sms: pos.receiptSending.sms && isSmsReady(settings as ISettingsData),
    },
  };
}

import "server-only";

import {
  hotelAgentCommissionsReport,
  hotelGuestHistoryReport,
  hotelNightAuditsReport,
  hotelOpenFoliosReport,
  hotelPaymentsByMethodReport,
  hotelRevenueSplitReport,
} from "@/lib/hotel/reports/hotel-desk-reports";
// Posmic D-844 (the service charge) and D-847 (a hotel's Reports tab).
import { hotelServiceChargeReport } from "@/lib/hotel/reports/service-charge-report";
import {
  hotelBookingSourcesReport,
  hotelDepositsHeldReport,
  hotelForecastReport,
  hotelInHouseGuestsReport,
  hotelManagerFlashReport,
  hotelMinibarReport,
  hotelRoomTypePerformanceReport,
} from "@/lib/hotel/reports/hotel-insight-reports";
// Posmic D-790 (d71427c3e): the PMS reports.
import { hotelFolioReconciliationReport, hotelHousekeepingReport, hotelMovementReport, hotelOccupancyReport, hotelOutOfOrderReport } from "@/lib/hotel/reports/pms-report-catalog";
import { cateringEquipmentOutReport, cateringEventMarginReport, cateringInstalmentsDueReport, cateringRevenueReport, cateringUpcomingEventsReport } from "@/lib/catering/reports/catering-report-catalog";

import type { ReportKey } from "@/lib/reports/report-catalog";
import type { ReportModule } from "@/lib/reports/report-module";
import { salesByDay, salesByHour, salesByMonth } from "@/lib/reports/sales/sales-by-time";
import { salesByBrand, salesByCategory, salesByProduct } from "@/lib/reports/sales/sales-by-item";
import { salesByBranch, salesByCustomer, salesByRegister, salesByStaff } from "@/lib/reports/sales/sales-by-party";
import { salesByTender } from "@/lib/reports/sales/sales-by-tender";
import { registerSessions } from "@/lib/reports/registers/register-sessions";
import { stockOnHand } from "@/lib/reports/inventory/stock-on-hand";
import { stockValuation } from "@/lib/reports/inventory/stock-valuation";
import { stockMovements } from "@/lib/reports/inventory/stock-movements";
import { lowStock } from "@/lib/reports/inventory/low-stock";
import { oversoldItems } from "@/lib/reports/inventory/oversold-items";
import { deadStock } from "@/lib/reports/inventory/dead-stock";
import { stockAging } from "@/lib/reports/inventory/stock-aging";
import { collectionPerformance } from "@/lib/reports/sales/collection-performance";
import { purchasesBySupplier } from "@/lib/reports/purchasing/purchases-by-supplier";
import { outstandingBills } from "@/lib/reports/purchasing/outstanding-bills";
import { profitByProduct } from "@/lib/reports/profit/profit-by-product";
import { profitByPeriod } from "@/lib/reports/profit/profit-by-period";
import { payablesAging, receivablesAging } from "@/lib/reports/finance/aging-reports";
import { customerStatement, supplierStatement } from "@/lib/reports/finance/party-statements";
import { giftCards, loyalty } from "@/lib/reports/loyalty/loyalty-and-gift-cards";
import { loyaltyByBranch, loyaltyByCustomer, loyaltyByTier } from "@/lib/reports/loyalty/loyalty-breakdowns";
import { salesByCustomerGroup } from "@/lib/reports/sales/sales-by-customer-group";
import { couponsReport } from "@/lib/reports/sales/coupons-report";
import { feedbackReport } from "@/lib/reports/sales/feedback-report";
import { promotionsReport } from "@/lib/reports/sales/promotions-report";
import { salesDiscounts } from "@/lib/reports/sales/sales-discounts";
import { trendingProducts } from "@/lib/reports/sales/trending-products";
import { stockAdjustments } from "@/lib/reports/inventory/stock-adjustments";
import { openingStock } from "@/lib/reports/inventory/opening-stock";
import { purchasesByProduct } from "@/lib/reports/purchasing/purchases-by-product";
import { customerReceipts, supplierPayments } from "@/lib/reports/finance/payments-by";
import { profitByGroup } from "@/lib/reports/profit/profit-by-group";
import { purchaseAndSale } from "@/lib/reports/finance/purchase-and-sale";
import { partySummary } from "@/lib/reports/finance/party-summary";
import { salesBySalesperson } from "@/lib/reports/sales/sales-by-salesperson";
import { salesByProvider } from "@/lib/reports/sales/sales-by-provider";
import { commissionByStaff } from "@/lib/reports/sales/commission-by-staff";
import { stockBatches } from "@/lib/reports/inventory/stock-batches";
import { brokenSizes } from "@/lib/reports/fashion/broken-sizes";
import { salesByAttribute } from "@/lib/reports/fashion/sales-by-attribute";
import { salesBySize } from "@/lib/reports/fashion/sales-by-size";
import { sellThrough } from "@/lib/reports/inventory/sell-through";
import { comboSales } from "@/lib/reports/sales/combo-sales";
import { kioskOrdersReport } from "@/lib/reports/sales/kiosk-orders";
import { quotationsReport } from "@/lib/reports/sales/quotations";
import { hrAttendanceSummary, hrLateAbsence, hrOvertime, hrRosterVsActual, hrTimeEntries } from "@/lib/reports/hr/attendance-reports";
import { hrLeaveBalances, hrLeaveTaken } from "@/lib/reports/hr/leave-reports";
import { hrHeadcount } from "@/lib/reports/hr/headcount";
import { hrAdvances, hrLabourVsSales } from "@/lib/reports/hr/pay-reports";
import { hrPayrollSummary } from "@/lib/reports/hr/payroll-summary";
import { hrPayrollItems } from "@/lib/reports/hr/payroll-items";
import { hrLabourCost } from "@/lib/reports/hr/labour-cost";
import { hrLateDeductions, hrTaxWithheld, hrVariablePay } from "@/lib/reports/hr/pay-line-reports";
import { hrGratuityLiability, hrProvidentFund } from "@/lib/reports/hr/statutory-reports";
import { hrExpenseClaimsReport, hrPayChangesReport, hrProbationDue, hrTrainingCompliance } from "@/lib/reports/hr/people-reports";
import { hrAppraisalResults, hrRecruitmentPipeline } from "@/lib/reports/hr/talent-reports";
import { hrStaffingNeed } from "@/lib/reports/hr/staffing-need";
// --- rst-t5 ---
import { covers } from "@/lib/reports/restaurant/covers";
import { deliveryTimes } from "@/lib/reports/restaurant/delivery-times";
import { kitchenTimes } from "@/lib/reports/restaurant/kitchen-times";
import { salesByChannel } from "@/lib/reports/restaurant/sales-by-channel";
import { tableTurns } from "@/lib/reports/restaurant/table-turns";
import { waiterSales } from "@/lib/reports/restaurant/waiter-sales";
// --- end rst-t5 ---

/** Every report's module by its key; `satisfies` makes a catalogue key without a module a type error. */
export const REPORT_MODULES = {
  "hotel-payments-by-method": hotelPaymentsByMethodReport,
  "hotel-revenue-split": hotelRevenueSplitReport,
  "hotel-open-folios": hotelOpenFoliosReport,
  "hotel-agent-commissions": hotelAgentCommissionsReport,
  "hotel-night-audits": hotelNightAuditsReport,
  "hotel-guest-history": hotelGuestHistoryReport,
  "hotel-service-charge": hotelServiceChargeReport,
  "hotel-manager-flash": hotelManagerFlashReport,
  "hotel-forecast": hotelForecastReport,
  "hotel-booking-sources": hotelBookingSourcesReport,
  "hotel-room-type-performance": hotelRoomTypePerformanceReport,
  "hotel-in-house-guests": hotelInHouseGuestsReport,
  "hotel-deposits-held": hotelDepositsHeldReport,
  "hotel-minibar": hotelMinibarReport,
  // Posmic D-790: the PMS reports.
  "hotel-occupancy": hotelOccupancyReport,
  "hotel-movement": hotelMovementReport,
  "hotel-housekeeping": hotelHousekeepingReport,
  "hotel-out-of-order": hotelOutOfOrderReport,
  "hotel-folio-reconciliation": hotelFolioReconciliationReport,
  // Catering port (D-808).
  "catering-upcoming-events": cateringUpcomingEventsReport,
  "catering-instalments-due": cateringInstalmentsDueReport,
  "catering-revenue": cateringRevenueReport,
  "catering-event-margin": cateringEventMarginReport,
  "catering-equipment-out": cateringEquipmentOutReport,
  "sales-by-day": salesByDay,
  "sales-by-month": salesByMonth,
  "sales-by-hour": salesByHour,
  "sales-by-product": salesByProduct,
  "sales-by-category": salesByCategory,
  "sales-by-brand": salesByBrand,
  "sales-by-customer": salesByCustomer,
  "sales-by-register": salesByRegister,
  "sales-by-branch": salesByBranch,
  "sales-by-tender": salesByTender,
  "sales-by-staff": salesByStaff,
  "register-sessions": registerSessions,
  "stock-on-hand": stockOnHand,
  "stock-valuation": stockValuation,
  "stock-movements": stockMovements,
  "low-stock": lowStock,
  "oversold-items": oversoldItems,
  "dead-stock": deadStock,
  "stock-aging": stockAging,
  "purchases-by-supplier": purchasesBySupplier,
  "outstanding-bills": outstandingBills,
  "profit-by-product": profitByProduct,
  "profit-by-period": profitByPeriod,
  "receivables-aging": receivablesAging,
  "payables-aging": payablesAging,
  "customer-statement": customerStatement,
  "supplier-statement": supplierStatement,
  loyalty,
  "loyalty-by-customer": loyaltyByCustomer,
  "loyalty-by-tier": loyaltyByTier,
  "loyalty-by-branch": loyaltyByBranch,
  "gift-cards": giftCards,
  "sales-by-customer-group": salesByCustomerGroup,
  "sales-discounts": salesDiscounts,
  coupons: couponsReport,
  feedback: feedbackReport,
  promotions: promotionsReport,
  "trending-products": trendingProducts,
  "stock-adjustments": stockAdjustments,
  "opening-stock": openingStock,
  "purchases-by-product": purchasesByProduct,
  "supplier-payments": supplierPayments,
  "profit-by-group": profitByGroup,
  "purchase-and-sale": purchaseAndSale,
  "party-summary": partySummary,
  "customer-receipts": customerReceipts,
  "sales-by-salesperson": salesBySalesperson,
  "sales-by-provider": salesByProvider,
  "commission-by-staff": commissionByStaff,
  "stock-batches": stockBatches,
  "broken-sizes": brokenSizes,
  "sales-by-attribute": salesByAttribute,
  "collection-performance": collectionPerformance,
  "sales-by-size": salesBySize,
  "sell-through": sellThrough,
  "combo-sales": comboSales,
  "kiosk-orders": kioskOrdersReport,
  quotations: quotationsReport,
  "hr-attendance-summary": hrAttendanceSummary,
  "hr-time-entries": hrTimeEntries,
  "hr-late-absence": hrLateAbsence,
  "hr-overtime": hrOvertime,
  "hr-roster-vs-actual": hrRosterVsActual,
  "hr-leave-balances": hrLeaveBalances,
  "hr-leave-taken": hrLeaveTaken,
  "hr-headcount": hrHeadcount,
  "hr-labour-vs-sales": hrLabourVsSales,
  "hr-advances": hrAdvances,
  "hr-payroll-summary": hrPayrollSummary,
  "hr-payroll-items": hrPayrollItems,
  "hr-labour-cost": hrLabourCost,
  "hr-late-deductions": hrLateDeductions,
  "hr-variable-pay": hrVariablePay,
  "hr-tax-withheld": hrTaxWithheld,
  "hr-provident-fund": hrProvidentFund,
  "hr-gratuity-liability": hrGratuityLiability,
  "hr-pay-changes": hrPayChangesReport,
  "hr-expense-claims": hrExpenseClaimsReport,
  "hr-probation-due": hrProbationDue,
  "hr-training-compliance": hrTrainingCompliance,
  "hr-recruitment-pipeline": hrRecruitmentPipeline,
  "hr-appraisal-results": hrAppraisalResults,
  "hr-staffing": hrStaffingNeed,
  // --- rst-t5 ---
  "table-turns": tableTurns,
  covers,
  "kitchen-times": kitchenTimes,
  "waiter-sales": waiterSales,
  "sales-by-channel": salesByChannel,
  "delivery-times": deliveryTimes,
  // --- end rst-t5 ---
} satisfies Record<ReportKey, ReportModule>;

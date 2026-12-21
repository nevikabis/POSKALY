import "server-only";

/**
 * Every module that registers tender kinds, imported for their side effect.
 * The sale service, the void, the balance collection and the POS page import
 * THIS, so a kind is registered before any of them runs.
 *
 * Append-only (BRIEF §12): L1 adds one line per module that calls
 * `registerTenderKind` (store credit, loyalty, gift cards). T1 never
 * implements those three kinds.
 */
import "@/lib/sales/builtin-tenders";
// L1: the three balance tenders, then the sale hooks (gift cards before loyalty).
import "@/lib/store-credit/tender";
import "@/lib/loyalty/tender";
import "@/lib/gift-cards/tender";
import "@/lib/gift-cards/sale-hooks";
import "@/lib/loyalty/sale-hooks";
// G2: a sale with a customer receipt on it is not voided.
import "@/lib/receivables/sale-hooks";
// CRM P10: a customer's purchase figures per branch, rebuilt by every sale, return and void.
import "@/lib/customers/customer-stats-hooks";
// CRM §4.8: a customer moved up a tier is congratulated, after the sale commits.
import "@/lib/marketing/automation-hooks";
// BT port wave 8: the restaurant's part in a sale (a tab completed, counter tickets) and its sale extras.
import "@/lib/restaurant/sale-hooks";
// rst-t3: a tab's tips (kept, voided with the sale) and the journals of tips and the service charge.
import "@/lib/restaurant/tips";
// BT port wave 9: a sale charged to a hotel room (and a folio's final bill) through the `room_charge` tender.
import "@/lib/hotel/folio/room-charge-tender";
// Catering port: a catering event's advance applied to its final bill, and the event closed with that sale.
import "@/lib/catering/close/catering-advance-tender";
// BT port wave 1: grocery weights on sale lines; a fashion gift receipt's return.
import "@/lib/sales/line-weight-hooks";
import "@/lib/fashion/gift-receipt-hooks";
// BT port wave 2: price lists and the price floor on a sale's lines; typed charges and cut pieces (hardware).
// BT port wave 3: B2B contract prices first (a contract line wins over every price list).
import "@/lib/customers/contracts/sale-hooks";
import "@/lib/price-lists/sale-hooks";
import "@/lib/price-policy/sale-hooks";
import "@/lib/invoice-charges/sale-hooks";
// BT port wave 3: customer minimum orders, supplier scheme accruals, the credit hold at the till, digital goods delivery.
import "@/lib/wholesale/moq/moq-sale-hooks";
import "@/lib/wholesale/schemes/scheme-sale-hooks";
import "@/lib/wholesale/credit/credit-sale-hooks";
import "@/lib/digital/sale-hooks";
// BT port wave 5: an appointment or a lab order sold at the till.
import "@/lib/appointments/sale-hooks";
// Clinic port B (posmic CLN-B, D-942): a clinic's tests on a return (refunded) and a void (back to "To bill").
import "@/lib/clinic/lab-sale-hooks";
// BT port wave 4: the trade-in and installment tenders (their sale hooks with them), and installments' accounting events.
import "@/lib/trade-ins/trade-in-tender";
import "@/lib/installments/installment-tender";
import "@/lib/installments/installment-accounting";
// BT port wave 6: memberships and packages (holdings made by a sale, package uses, the member price); a gym's lifetime and shared holdings.
import "@/lib/memberships/sale-hooks";
import "@/lib/memberships/line-pricing";
import "@/lib/gym/members/gym-sale-hooks";

export {};

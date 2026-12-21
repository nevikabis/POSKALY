"use client";

/**
 * Modules that extend the till, imported for their side effect: tender
 * dialog slots (`registerTenderSlot`), receipt line slots
 * (`registerReceiptSlot`) and the return dialog's refund hooks. The
 * terminal imports THIS, so every slot is registered before it renders.
 *
 * Append-only (BRIEF §12): L1 adds one line per module under
 * components/pos/loyalty/ and components/pos/gift-cards/.
 */
import "@/components/pos/receipt-slots";
// L1: store credit, points and gift cards at the till.
import "@/components/pos/loyalty/store-credit-slot";
import "@/components/pos/loyalty/tender-slot";
import "@/components/pos/loyalty/receipt-lines";
import "@/components/pos/gift-cards/tender-slot";
import "@/components/pos/gift-cards/gift-card-till";
import "@/components/pos/gift-cards/receipt-lines";
// G2: a customer pays what they owe at the counter.
import "@/components/pos/receivables/till-receipt";
// HRM W1-B: the time clock at the till (shown only while HR is on).
import "@/components/pos/time-clock-extension";
// BT port wave 2: the hardware till (Charges, cut pieces) and the auto parts till (Vehicle, part numbers, core deposit).
import "@/components/hardware/hardware-till";
import "@/components/auto-parts/auto-parts-till";
// BT port wave 4: a trade-in taken as part payment (online only; Settings → Ways to pay may cap it per sale).
import "@/components/pos/trade-ins/trade-in-slot";
// BT port wave 9: a sale charged to a hotel guest's room (offered only to a hotel's till, online only).
import "@/components/hotel/room-charge-slot";
// BT port wave 3: a held customer's credit warning before pay (overdue past the days, or blacklisted for credit).
import "@/components/wholesale/credit/credit-till";
import "@/components/pos/packages/package-till";
// BT port wave 5: an appointment or a lab order brought to the till (`/pos?appointment=` / `?lab=`).
import "@/components/appointments/till-handoff-host";
// Gym & Club fixes (B5): the till opened for a person and a plan (`/pos?customer=&plan=`).
import "@/components/pos/till-customer-handoff";
// Gym & Club fixes (B10): "Add the other members" after a couple's or family plan is sold.
import "@/components/gym/group-complete-slot";

export {};

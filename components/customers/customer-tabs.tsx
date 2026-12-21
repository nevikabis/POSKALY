"use client";

import type { ReactNode } from "react";
import dynamic from "next/dynamic";
import { Building2 } from "@/components/icons/i/building-2";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { Car } from "@/components/icons/i/car";
import { ClipboardList } from "@/components/icons/i/clipboard-list";
import { FileText } from "@/components/icons/i/file-text";
import { Gift } from "@/components/icons/i/gift";
import { ListTodo } from "@/components/icons/i/list-todo";
import { MessagesSquare } from "@/components/icons/i/messages-square";
import { ScrollText } from "@/components/icons/i/scroll-text";
import { ShoppingBag } from "@/components/icons/i/shopping-bag";
import { Star } from "@/components/icons/i/star";
import { StickyNote } from "@/components/icons/i/sticky-note";
import { User } from "@/components/icons/i/user";
import { Users } from "@/components/icons/i/users";
import { Wallet } from "@/components/icons/i/wallet";
import type { LucideIcon } from "@/components/icons/types";
import { Skeleton } from "@/components/ui/skeleton";
import { CustomerGiftCardsTab } from "@/components/gift-cards/customer-gift-cards-tab";
import { CustomerLoyaltyTab } from "@/components/loyalty/customer-loyalty-tab";
import { CustomerStatementTab } from "@/components/receivables/customer-statement-tab";
import type { CustomerDetail, CustomerGroupRow } from "@/lib/customers/customer-types";
import type { NavFeature } from "@/lib/navigation/nav";
import type { PartyNoteRow } from "@/lib/parties/party-notes";
import { CustomerProfileTab } from "./tabs/profile-tab";
import { CustomerNotesTab } from "./tabs/notes-tab";
import { CustomerStoreCreditTab } from "./tabs/store-credit-tab";

// T1: loaded when the tab is first opened (its tables and period picker stay off the page's first load).
const CustomerPurchasesTab = dynamic(() => import("./tabs/purchases-tab").then((module) => module.CustomerPurchasesTab), {
  loading: () => <Skeleton className="h-64 w-full rounded-card" />,
});
const CustomerQuotationsTab = dynamic(() => import("./tabs/quotations-tab").then((module) => module.CustomerQuotationsTab), {
  loading: () => <Skeleton className="h-64 w-full rounded-card" />,
});
// CRM §4.5: loaded when first opened, as Purchases.
const CustomerMessagesTab = dynamic(() => import("./tabs/messages-tab").then((module) => module.CustomerMessagesTab), {
  loading: () => <Skeleton className="h-64 w-full rounded-card" />,
});
// CRM 2 P48: loaded when first opened, as Messages.
const CompanyContactsTab = dynamic(() => import("@/components/b2b/customer-tab-entries").then((module) => module.CompanyContactsTab), { loading: () => <Skeleton className="h-64 w-full rounded-card" /> });
const CompanyPortalUsersTab = dynamic(() => import("@/components/b2b/customer-tab-entries").then((module) => module.CompanyPortalUsersTab), { loading: () => <Skeleton className="h-64 w-full rounded-card" /> });
const CompanyOrdersTabEntry = dynamic(() => import("@/components/b2b/customer-tab-entries").then((module) => module.CompanyOrdersTabEntry), { loading: () => <Skeleton className="h-64 w-full rounded-card" /> });
// Auto parts port (tab 4): the customer's vehicles, while `autoparts.vehicles` is open.
const CustomerVehiclesTab = dynamic(() => import("./customer-vehicles-tab").then((module) => module.CustomerVehiclesTab), {
  loading: () => <Skeleton className="h-64 w-full rounded-card" />,
});
// The customer's appointments (and the appointment drawer), while the appointments module is open.
const CustomerAppointmentsTab = dynamic(() => import("./tabs/appointments-tab").then((module) => module.CustomerAppointmentsTab), {
  loading: () => <Skeleton className="h-64 w-full rounded-card" />,
});
const CustomerTasksTab = dynamic(() => import("./tasks/customer-tasks-tab").then((module) => module.CustomerTasksTab), {
  loading: () => <Skeleton className="h-64 w-full rounded-card" />,
});

/**
 * The tabs of a customer's page, as data. Append-only for later sessions
 * (BRIEF §12): T1 adds "Purchase history" (the customer's sales, scoped to
 * the viewer's branches), G2 "Statement" (dues, receipts, aging), L1
 * "Loyalty" and "Gift cards". A session appends one entry here with its
 * component (lazy-load anything heavy with `next/dynamic`), its label's
 * `customers.tabs.<key>` in the 18 locale files, and the permission that
 * shows it. The page renders only the tabs the viewer may see.
 */

export interface CustomerTabContext {
  customer: CustomerDetail;
  notes: PartyNoteRow[];
  groups: CustomerGroupRow[];
  permissions: readonly string[];
  /** Re-read the customer (after a change that moved their balances). */
  refresh: () => Promise<void>;
  onCustomerChange: (customer: CustomerDetail) => void;
  onNoteAdded: (note: PartyNoteRow) => void;
  /** Opens another tab of the page (the profile's "Upcoming appointment" opens Appointments). */
  openTab?: (key: string) => void;
}

export interface CustomerTabDefinition {
  /** The tab's id and its `customers.tabs.<key>` label. */
  key: string;
  /** English label: the fallback while a locale lacks the key. */
  label: string;
  icon: LucideIcon;
  /** Shown when the viewer holds any of these; absent, whoever opens the page. */
  permission?: readonly string[];
  /** Belongs to a part the business can switch off (lib/navigation/nav-features.ts): gone while it is. */
  feature?: NavFeature;
  /** A business-type feature the shop must have open (`useShell().features`): gone while it is not. */
  openFeature?: string;
  render: (context: CustomerTabContext) => ReactNode;
}

export const CUSTOMER_DETAIL_TABS: CustomerTabDefinition[] = [
  { key: "profile", label: "Profile", icon: User, render: (context) => <CustomerProfileTab {...context} /> },
  // T1: what they bought, at the viewer's branches (`sales.view`, as the sales list).
  { key: "purchases", label: "Purchases", icon: ShoppingBag, permission: ["sales.view"], render: (context) => <CustomerPurchasesTab {...context} /> },
  { key: "notes", label: "Notes", icon: StickyNote, render: (context) => <CustomerNotesTab {...context} /> },
  // CRM §4.5: every message sent to them (receipts, reminders, offers), `customers.view` as the page.
  { key: "messages", label: "Messages", icon: MessagesSquare, permission: ["customers.view"], render: (context) => <CustomerMessagesTab {...context} /> },
  { key: "storeCredit", label: "Store credit", icon: Wallet, render: (context) => <CustomerStoreCreditTab {...context} /> },
  // G12 (2026-10-19): customers.view, as the page; loyalty.manage is the loyalty reports' key.
  { key: "loyalty", label: "Loyalty", icon: Star, permission: ["customers.view"], render: (context) => <CustomerLoyaltyTab {...context} /> },
  { key: "giftCards", label: "Gift cards", icon: Gift, permission: ["gift_cards.manage", "customers.view"], feature: "giftCards", render: (context) => <CustomerGiftCardsTab {...context} /> },
  // G2: what they owe, sale by sale and receipt by receipt, and how old it is.
  { key: "statement", label: "Statement", icon: FileText, permission: ["accounting.view", "sales.receipt"], render: (context) => <CustomerStatementTab {...context} /> },
  // docs/QUOTATION_PLAN.md §4.7: the price offers made to them, gone while quotations are switched off.
  { key: "quotations", label: "Quotations", icon: ScrollText, permission: ["quotations.view"], feature: "quotations", render: (context) => <CustomerQuotationsTab {...context} /> },
  // CRM 2 P48 (X2-D): follow-up tasks with them, and a new one by hand.
  { key: "followUps", label: "Follow-ups", icon: ListTodo, permission: ["customers.view"], render: (context) => <CustomerTasksTab {...context} /> },
  // BT port wave 3 (posmic COM-B1, COM-B2): a company account's contacts, B2B portal users and portal orders, while "B2B portal" is on.
  { key: "contacts", label: "Contacts", icon: Building2, permission: ["customers.view"], feature: "bt:b2b", render: (context) => <CompanyContactsTab {...context} /> },
  { key: "portalUsers", label: "Portal users", icon: Users, permission: ["customers.view"], feature: "bt:b2b", render: (context) => <CompanyPortalUsersTab {...context} /> },
  { key: "companyOrders", label: "Orders", icon: ClipboardList, permission: ["customers.view"], feature: "bt:b2b", render: (context) => <CompanyOrdersTabEntry {...context} /> },
  // Auto parts port (tab 4): registration, model, odometer and next service of each of their vehicles.
  { key: "vehicles", label: "Vehicles", icon: Car, permission: ["customers.view"], openFeature: "autoparts.vehicles", render: (context) => <CustomerVehiclesTab {...context} /> },
  // The customer's appointments, upcoming first (a business with the appointments module).
  { key: "appointments", label: "Appointments", icon: CalendarClock, permission: ["appointments.view"], openFeature: "appointments.booking", render: (context) => <CustomerAppointmentsTab {...context} /> },
];

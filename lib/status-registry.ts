import { AlarmClock } from "@/components/icons/filled/alarm-clock";
import { Archive } from "@/components/icons/i/archive";
import { Armchair } from "@/components/icons/i/armchair";
import { ArrowDown } from "@/components/icons/i/arrow-down";
import { ArrowRightLeft } from "@/components/icons/i/arrow-right-left";
import { ArrowUp } from "@/components/icons/i/arrow-up";
import { BadgeCheck } from "@/components/icons/filled/badge-check";
import { Ban } from "@/components/icons/i/ban";
import { Banknote } from "@/components/icons/filled/banknote";
import { BellOff } from "@/components/icons/i/bell-off";
import { BellRing } from "@/components/icons/filled/bell-ring";
import { Bike } from "@/components/icons/filled/bike";
import { BookUser } from "@/components/icons/i/book-user";
import { Building2 } from "@/components/icons/i/building-2";
import { CalendarCheck } from "@/components/icons/i/calendar-check";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { CalendarX } from "@/components/icons/i/calendar-x";
import { Check } from "@/components/icons/filled/check";
import { ChefHat } from "@/components/icons/filled/chef-hat";
import { CircleAlert } from "@/components/icons/filled/circle-alert";
import { CircleCheck } from "@/components/icons/filled/circle-check";
import { CircleDashed } from "@/components/icons/i/circle-dashed";
import { CircleDot } from "@/components/icons/filled/circle-dot";
import { CircleEllipsis } from "@/components/icons/i/circle-ellipsis";
import { CircleHelp } from "@/components/icons/i/circle-help";
import { CircleMinus } from "@/components/icons/i/circle-minus";
import { CircleOff } from "@/components/icons/i/circle-off";
import { CirclePause } from "@/components/icons/i/circle-pause";
import { CircleSlash } from "@/components/icons/i/circle-slash";
import { CircleX } from "@/components/icons/filled/circle-x";
import { ClipboardCheck } from "@/components/icons/filled/clipboard-check";
import { ClipboardList } from "@/components/icons/filled/clipboard-list";
import { Clock } from "@/components/icons/filled/clock";
import { Download } from "@/components/icons/filled/download";
import { Eye } from "@/components/icons/filled/eye";
import { FileCheck } from "@/components/icons/filled/file-check";
import { FilePen } from "@/components/icons/i/file-pen";
import { Hand } from "@/components/icons/i/hand";
import { HandHelping } from "@/components/icons/i/hand-helping";
import { HandPlatter } from "@/components/icons/i/hand-platter";
import { Handshake } from "@/components/icons/i/handshake";
import { Hourglass } from "@/components/icons/filled/hourglass";
import { Inbox } from "@/components/icons/i/inbox";
import { Link } from "@/components/icons/filled/link";
import { Loader } from "@/components/icons/i/loader";
import { Lock } from "@/components/icons/filled/lock";
import { LockOpen } from "@/components/icons/i/lock-open";
import { Mail } from "@/components/icons/filled/mail";
import { MailCheck } from "@/components/icons/i/mail-check";
import { MailX } from "@/components/icons/i/mail-x";
import { Megaphone } from "@/components/icons/i/megaphone";
import { Minus } from "@/components/icons/i/minus";
import { Moon } from "@/components/icons/i/moon";
import { NotebookPen } from "@/components/icons/i/notebook-pen";
import { PackageCheck } from "@/components/icons/i/package-check";
import { PackageMinus } from "@/components/icons/i/package-minus";
import { PackageOpen } from "@/components/icons/i/package-open";
import { PackageX } from "@/components/icons/i/package-x";
import { PartyPopper } from "@/components/icons/i/party-popper";
import { PenLine } from "@/components/icons/filled/pen-line";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { Replace } from "@/components/icons/filled/replace";
import { Send } from "@/components/icons/filled/send";
import { Share2 } from "@/components/icons/i/share-2";
import { ShieldCheck } from "@/components/icons/filled/shield-check";
import { SkipForward } from "@/components/icons/filled/skip-forward";
import { SprayCan } from "@/components/icons/i/spray-can";
import { TicketX } from "@/components/icons/i/ticket-x";
import { Timer } from "@/components/icons/i/timer";
import { TreePalm } from "@/components/icons/i/tree-palm";
import { TriangleAlert } from "@/components/icons/filled/triangle-alert";
import { Truck } from "@/components/icons/filled/truck";
import { Undo2 } from "@/components/icons/i/undo-2";
import { Unlink } from "@/components/icons/i/unlink";
import { UserCheck } from "@/components/icons/i/user-check";
import { UserMinus } from "@/components/icons/i/user-minus";
import { UserX } from "@/components/icons/i/user-x";
import { Wallet } from "@/components/icons/i/wallet";
import { Wrench } from "@/components/icons/i/wrench";
import type { LucideIcon } from "@/components/icons/types";

/**
 * GU W1-T5 (docs/web-glow-up/DESIGN.md §3.3): every status the web shows, in one place: its colour family, its
 * lucide icon and the catalogue key of its word (P3: a status is an icon, a word and a colour). The 93 local maps
 * (`STATUS_TONE`, `STATUS_CLASS`, `STATUS_VARIANT`, …; AUDIT GA-6) are the source of the states; Wave 5 points them
 * here. A word is the key the screen already reads (`sales.status.completed`); a state that had none reads
 * `glowUp.status.<domain>.<state>` (packages/i18n/pending/GU.en.json).
 *
 * The families, one meaning each (P2), with the rule that settled a state whose old colour said otherwise:
 * - success: finished and good (completed, paid, received, applied, delivered, active, in stock);
 * - info: under way or with the other side (sent, in transit, counting, in progress, an approval that still has a
 *   step after it: a claim approved, then paid);
 * - warning: waits for someone here, or done in part (pending, waiting for approval, unpaid, partly paid, low stock,
 *   retrying, on hold);
 * - danger: failed, refused, overdue, undone (rejected, declined, failed, overdue, out of stock, void, reversed,
 *   revoked, no-show, blocked);
 * - neutral: not started, over or set aside (draft, closed, cancelled, withdrawn, archived, inactive, expired, none);
 * - violet: handed on or turned into something else (converted, requested, with the supplier, a holiday, food ready
 *   at the pass);
 * - cyan: later or elsewhere (scheduled, booked, a table's order in the kitchen).
 *
 * Components never build a class name from a family: they take `STATUS_CLASSES[family]` (Tailwind sees each name
 * whole here). Icons are imported one by one, so a bundle carries only these.
 */

export const STATUS_FAMILIES = ["neutral", "info", "success", "warning", "danger", "violet", "cyan"] as const;
export type StatusFamily = (typeof STATUS_FAMILIES)[number];

/** A family's four tokens (globals.css `--status-<family>[-ink|-soft|-line]`): dot or icon, word, fill, edge. */
export interface StatusClasses {
  /** Icons and dots. */
  solid: string;
  /** Words. */
  ink: string;
  /** A soft pill's fill. */
  soft: string;
  /** A pill's or a chip's edge. */
  line: string;
}

export const STATUS_CLASSES: Readonly<Record<StatusFamily, StatusClasses>> = {
  neutral: { solid: "bg-status-neutral", ink: "text-status-neutral-ink", soft: "bg-status-neutral-soft", line: "border-status-neutral-line" },
  info: { solid: "bg-status-info", ink: "text-status-info-ink", soft: "bg-status-info-soft", line: "border-status-info-line" },
  success: { solid: "bg-status-success", ink: "text-status-success-ink", soft: "bg-status-success-soft", line: "border-status-success-line" },
  warning: { solid: "bg-status-warning", ink: "text-status-warning-ink", soft: "bg-status-warning-soft", line: "border-status-warning-line" },
  danger: { solid: "bg-status-danger", ink: "text-status-danger-ink", soft: "bg-status-danger-soft", line: "border-status-danger-line" },
  violet: { solid: "bg-status-violet", ink: "text-status-violet-ink", soft: "bg-status-violet-soft", line: "border-status-violet-line" },
  cyan: { solid: "bg-status-cyan", ink: "text-status-cyan-ink", soft: "bg-status-cyan-soft", line: "border-status-cyan-line" },
};

/** The six states of a restaurant table (the web till's `TableState`, spelled here because the kit cannot import an app). */
export type TableStateKey = "free" | "seated" | "ordering" | "served" | "ready" | "clearing";

/** The tables' states in the order of an order's life: the filter chips and the legend follow it. */
export const TABLE_STATE_ORDER: readonly TableStateKey[] = ["free", "seated", "ordering", "served", "ready", "clearing"];

/**
 * One table state's classes (TABLES-VIEW-2 §3, globals.css `--table-<state>[-fill|-ink]`): fixed colours that do not
 * follow the business's brand, unlike the `--status-*` families. Whole class names, so Tailwind sees each one.
 */
export interface TableStateClasses {
  /** The background of a card, a chip, a tile, a panel head. */
  fill: string;
  /** Every word and icon on the fill. */
  ink: string;
  /** The solid colour: a taken chair, the active chip. */
  solid: string;
  /** The edge. */
  edge: string;
  /** A chair no one sits on. */
  chairFree: string;
  /** The edge a chip takes on hover. */
  hoverEdge: string;
  /** An icon drawn in the solid colour on a neutral surface (a count-0 chip). */
  icon: string;
  /** The order-stage track on the fill: reached segments, upcoming segments. */
  trackOnFill: string;
  trackOnFillUpcoming: string;
}

export const TABLE_STATE_CLASSES: Readonly<Record<TableStateKey, TableStateClasses>> = {
  free: { fill: "bg-table-free-fill", ink: "text-table-free-ink", solid: "bg-table-free", edge: "border-table-free", chairFree: "bg-table-free/35", hoverEdge: "hover:border-table-free", icon: "text-table-free", trackOnFill: "bg-table-free-ink", trackOnFillUpcoming: "bg-table-free-ink/20" },
  seated: { fill: "bg-table-seated-fill", ink: "text-table-seated-ink", solid: "bg-table-seated", edge: "border-table-seated", chairFree: "bg-table-seated/35", hoverEdge: "hover:border-table-seated", icon: "text-table-seated", trackOnFill: "bg-table-seated-ink", trackOnFillUpcoming: "bg-table-seated-ink/20" },
  ordering: { fill: "bg-table-ordering-fill", ink: "text-table-ordering-ink", solid: "bg-table-ordering", edge: "border-table-ordering", chairFree: "bg-table-ordering/35", hoverEdge: "hover:border-table-ordering", icon: "text-table-ordering", trackOnFill: "bg-table-ordering-ink", trackOnFillUpcoming: "bg-table-ordering-ink/20" },
  served: { fill: "bg-table-served-fill", ink: "text-table-served-ink", solid: "bg-table-served", edge: "border-table-served", chairFree: "bg-table-served/35", hoverEdge: "hover:border-table-served", icon: "text-table-served", trackOnFill: "bg-table-served-ink", trackOnFillUpcoming: "bg-table-served-ink/20" },
  ready: { fill: "bg-table-ready-fill", ink: "text-table-ready-ink", solid: "bg-table-ready", edge: "border-table-ready", chairFree: "bg-table-ready/35", hoverEdge: "hover:border-table-ready", icon: "text-table-ready", trackOnFill: "bg-table-ready-ink", trackOnFillUpcoming: "bg-table-ready-ink/20" },
  clearing: { fill: "bg-table-clearing-fill", ink: "text-table-clearing-ink", solid: "bg-table-clearing", edge: "border-table-clearing", chairFree: "bg-table-clearing/35", hoverEdge: "hover:border-table-clearing", icon: "text-table-clearing", trackOnFill: "bg-table-clearing-ink", trackOnFillUpcoming: "bg-table-clearing-ink/20" },
};

/** The kitchen display's three columns, and the look of a void ticket (a cancellation) in any of them. */
export type KdsStateKey = "new" | "preparing" | "ready" | "void";

/**
 * One kitchen-display state's classes (POS-032, globals.css `--kds-<state>[-tint|-ink]`): a fixed palette that does not
 * follow the brand. Red and amber are not column colours: they mean a ticket's age alone. Whole class names.
 */
export interface KdsStateClasses {
  /** The tinted block at a card's top, and a column's icon tile. */
  tint: string;
  /** Every word and icon on the tint. */
  ink: string;
  /** The solid colour: a column's count pill. */
  solid: string;
  /** A column header's 4 px rule, and an age bar that is calm. */
  rule: string;
  /** The age bar's track on the tint. */
  track: string;
}

export const KDS_STATE_CLASSES: Readonly<Record<KdsStateKey, KdsStateClasses>> = {
  new: { tint: "bg-kds-new-tint", ink: "text-kds-new-ink", solid: "bg-kds-new", rule: "bg-kds-new", track: "bg-kds-new-ink/15" },
  preparing: { tint: "bg-kds-preparing-tint", ink: "text-kds-preparing-ink", solid: "bg-kds-preparing", rule: "bg-kds-preparing", track: "bg-kds-preparing-ink/15" },
  ready: { tint: "bg-kds-ready-tint", ink: "text-kds-ready-ink", solid: "bg-kds-ready", rule: "bg-kds-ready", track: "bg-kds-ready-ink/15" },
  void: { tint: "bg-kds-void-tint", ink: "text-kds-void-ink", solid: "bg-kds-late", rule: "bg-kds-late", track: "bg-kds-void-ink/15" },
};

/** How old a ticket is on the board: calm, warm (past half the "Late after" time), late, or from an earlier business day. */
export type KdsAgeKey = "calm" | "warm" | "late" | "stale";

/** One age level's classes (POS-032). Only `late` is red. */
export interface KdsAgeClasses {
  /** The age chip's fill and word. */
  chip: string;
  /** The age bar's fill; null: the state's own colour for calm, no bar for a stale ticket. */
  bar: string | null;
  /** The card's border. */
  edge: string;
}

export const KDS_AGE_CLASSES: Readonly<Record<KdsAgeKey, KdsAgeClasses>> = {
  calm: { chip: "bg-kds-page text-foreground", bar: null, edge: "border border-border" },
  warm: { chip: "bg-kds-warm-fill text-kds-warm-ink", bar: "bg-kds-warm", edge: "border border-border" },
  late: { chip: "bg-kds-late text-kds-on-solid", bar: "bg-kds-late", edge: "border-2 border-kds-late" },
  stale: { chip: "bg-kds-page text-ink-3", bar: null, edge: "border border-border" },
};

/** An icon's colour by family (`text-` on the solid token), for an icon drawn beside a word. */
export const STATUS_ICON_CLASSES: Readonly<Record<StatusFamily, string>> = {
  neutral: "text-status-neutral",
  info: "text-status-info",
  success: "text-status-success",
  warning: "text-status-warning",
  danger: "text-status-danger",
  violet: "text-status-violet",
  cyan: "text-status-cyan",
};

/**
 * The families whose status glyph is drawn filled (the kit's icon rule, components/icons): success, warning, danger
 * and info read better as solid glyphs at 14–16px; neutral, violet and cyan (states in progress or set aside) stay outline.
 */
export const STATUS_FILLED: Readonly<Record<StatusFamily, boolean>> = {
  neutral: false,
  info: true,
  success: true,
  warning: true,
  danger: true,
  violet: false,
  cyan: false,
};

/** One state's look and word. */
export interface StatusEntry {
  family: StatusFamily;
  icon: LucideIcon;
  /** The full catalogue key of its word (`sales.status.completed`). */
  labelKey: string;
}

/** A row of the registry: a domain, one of its states and how it shows. */
export interface StatusRow<D extends string = string, S extends string = string> extends StatusEntry {
  domain: D;
  state: S;
}

function s<D extends string, S extends string>(domain: D, state: S, family: StatusFamily, icon: LucideIcon, labelKey: string): StatusRow<D, S> {
  return { domain, state, family, icon, labelKey };
}

/** Every state, by domain. A state's key is the value the API answers (`partially_paid`). */
export const STATUS_ROWS = [
  // ---- Sales and money --------------------------------------------------------------------------------------
  // sales/sales-ui.tsx STATUS_STYLES
  s("sale", "completed", "success", CircleCheck, "sales.status.completed"),
  s("sale", "partially_returned", "warning", Undo2, "sales.status.partially_returned"),
  s("sale", "returned", "neutral", Undo2, "sales.status.returned"),
  s("sale", "voided", "danger", CircleSlash, "sales.status.voided"),
  // sales/sales-ui.tsx PAYMENT_STYLES (+ "On account" for a credit sale not yet paid)
  s("payment", "paid", "success", CircleCheck, "sales.paymentStatus.paid"),
  s("payment", "partially_paid", "warning", CircleDashed, "sales.paymentStatus.partially_paid"),
  s("payment", "unpaid", "warning", CircleAlert, "sales.paymentStatus.unpaid"),
  s("payment", "on_account", "warning", BookUser, "sales.paymentStatus.onAccount"),
  // sales/returns-data-table.tsx: a return refunded as an exchange
  s("return", "pending", "warning", Hourglass, "sales.returns.filters.exchange_pending"),
  s("return", "used", "success", CircleCheck, "sales.returns.filters.exchange_used"),
  s("return", "settled", "success", Handshake, "sales.returns.filters.exchange_settled"),
  // sales/quotations/quotation-list.tsx statusTone
  s("quotation", "draft", "neutral", FilePen, "quotations.screens.status.draft"),
  s("quotation", "sent", "info", Send, "quotations.screens.status.sent"),
  s("quotation", "accepted", "success", CircleCheck, "quotations.screens.status.accepted"),
  s("quotation", "declined", "danger", CircleX, "quotations.screens.status.declined"),
  s("quotation", "expired", "neutral", CalendarX, "quotations.screens.status.expired"),
  s("quotation", "converted", "violet", ArrowRightLeft, "quotations.screens.status.converted"),
  s("quotation", "cancelled", "neutral", Ban, "quotations.screens.status.cancelled"),
  // sales/sales-ui.tsx SessionStatusBadge
  s("registerSession", "open", "success", LockOpen, "sales.sessions.open"),
  s("registerSession", "closed", "neutral", Lock, "sales.sessions.closed"),
  // receivables/receivables-ui.tsx STATUS_STYLE: a customer's payment received
  s("receipt", "posted", "success", CircleCheck, "receivables.status.posted"),
  s("receipt", "reversed", "danger", Undo2, "receivables.status.reversed"),
  // gift-cards/gift-card-ui.tsx STATUS_STYLES
  s("giftCard", "active", "success", CircleCheck, "giftCards.status.active"),
  s("giftCard", "redeemed", "neutral", Wallet, "giftCards.status.redeemed"),
  s("giftCard", "void", "danger", CircleSlash, "giftCards.status.void"),
  s("giftCard", "expired", "neutral", CalendarX, "giftCards.status.expired"),
  s("giftCard", "blocked", "danger", Lock, "giftCards.status.blocked"),
  // gift-cards/gift-card-delivery-card.tsx STATUS_STYLES (a queued one reads "Sending", as today)
  s("giftCardDelivery", "queued", "info", Loader, "giftCards.delivery.status.sending"),
  s("giftCardDelivery", "sending", "info", Loader, "giftCards.delivery.status.sending"),
  s("giftCardDelivery", "retrying", "warning", RefreshCw, "giftCards.delivery.status.retrying"),
  s("giftCardDelivery", "sent", "success", MailCheck, "giftCards.delivery.status.sent"),
  s("giftCardDelivery", "failed", "danger", MailX, "giftCards.delivery.status.failed"),
  s("giftCardDelivery", "cancelled", "neutral", Ban, "giftCards.delivery.status.cancelled"),
  // sales/sale-fiscal.tsx TONES: a sale with the tax authority
  s("eInvoice", "none", "neutral", CircleDashed, "sales.fiscal.status.none"),
  s("eInvoice", "pending", "warning", Hourglass, "sales.fiscal.status.pending"),
  s("eInvoice", "failed", "danger", CircleX, "sales.fiscal.status.failed"),
  s("eInvoice", "cleared", "success", CircleCheck, "sales.fiscal.status.cleared"),
  s("eInvoice", "reported", "success", FileCheck, "sales.fiscal.status.reported"),
  s("eInvoice", "cancelled", "neutral", Ban, "sales.fiscal.status.cancelled"),
  // sales/einvoicing-queue.tsx: an item of the queue
  s("eInvoiceQueue", "pending", "warning", Hourglass, "einvoicingQueue.status.pending"),
  s("eInvoiceQueue", "sending", "info", Loader, "einvoicingQueue.status.sending"),
  s("eInvoiceQueue", "failed", "danger", CircleX, "einvoicingQueue.status.failed"),

  // ---- Purchasing ---------------------------------------------------------------------------------------------
  // purchasing/purchasing-ui.tsx ORDER_STYLE
  s("purchaseOrder", "draft", "neutral", FilePen, "purchasing.orderStatus.draft"),
  s("purchaseOrder", "waiting_approval", "warning", Hourglass, "purchasing.orderStatus.waiting_approval"),
  s("purchaseOrder", "sent", "info", Send, "purchasing.orderStatus.sent"),
  s("purchaseOrder", "partially_received", "warning", PackageOpen, "purchasing.orderStatus.partially_received"),
  s("purchaseOrder", "received", "success", PackageCheck, "purchasing.orderStatus.received"),
  s("purchaseOrder", "closed", "neutral", Lock, "purchasing.orderStatus.closed"),
  s("purchaseOrder", "cancelled", "neutral", Ban, "purchasing.orderStatus.cancelled"),
  // purchasing/purchasing-ui.tsx BILLING_STYLE + ReceiptReversedBadge
  s("goodsReceipt", "unbilled", "warning", CircleAlert, "purchasing.billingStatus.unbilled"),
  s("goodsReceipt", "partially_billed", "warning", CircleDashed, "purchasing.billingStatus.partially_billed"),
  s("goodsReceipt", "billed", "success", CircleCheck, "purchasing.billingStatus.billed"),
  s("goodsReceipt", "reversed", "danger", Undo2, "purchasing.receipts.status.reversed"),
  // purchasing/purchasing-ui.tsx BillStatusBadge
  s("supplierBill", "unpaid", "warning", CircleAlert, "purchasing.billStatus.unpaid"),
  s("supplierBill", "partially_paid", "warning", CircleDashed, "purchasing.billStatus.partially_paid"),
  s("supplierBill", "paid", "success", CircleCheck, "purchasing.billStatus.paid"),
  s("supplierBill", "void", "danger", CircleSlash, "purchasing.billStatus.void"),
  s("supplierBill", "overdue", "danger", AlarmClock, "purchasing.billStatus.overdue"),
  // purchasing/supplier-payments-table.tsx REVERSED_BADGE (a posted payment wears none)
  s("supplierPayment", "reversed", "danger", Undo2, "purchasing.payments.status.reversed"),
  // purchasing/rfqs/rfq-ui.tsx STYLE
  s("rfq", "draft", "neutral", FilePen, "purchasing.rfqs.status.draft"),
  s("rfq", "sent", "info", Send, "purchasing.rfqs.status.sent"),
  s("rfq", "closed", "neutral", Lock, "purchasing.rfqs.status.closed"),
  s("rfq", "cancelled", "neutral", Ban, "purchasing.rfqs.status.cancelled"),
  // purchasing/landed-costs/landed-cost-ui.tsx
  s("landedCost", "posted", "success", CircleCheck, "purchasing.landedCosts.status.posted"),
  s("landedCost", "void", "danger", CircleSlash, "purchasing.landedCosts.status.void"),

  // ---- Inventory ----------------------------------------------------------------------------------------------
  // inventory/inventory-ui.tsx TRANSFER_STATUS_STYLE
  s("transfer", "requested", "violet", HandHelping, "inventory.transfers.status.requested"),
  s("transfer", "draft", "neutral", FilePen, "inventory.transfers.status.draft"),
  s("transfer", "ready_to_ship", "info", PackageOpen, "inventory.transfers.status.ready_to_ship"),
  s("transfer", "in_transit", "info", Truck, "inventory.transfers.status.in_transit"),
  s("transfer", "completed", "success", PackageCheck, "inventory.transfers.status.completed"),
  s("transfer", "cancelled", "neutral", Ban, "inventory.transfers.status.cancelled"),
  s("transfer", "declined", "danger", CircleX, "inventory.transfers.status.declined"),
  // inventory/inventory-ui.tsx COUNT_STATUS_STYLE
  s("stockCount", "counting", "info", ClipboardList, "inventory.counts.status.counting"),
  s("stockCount", "submitted", "warning", Hourglass, "inventory.counts.status.submitted"),
  s("stockCount", "approved", "success", ClipboardCheck, "inventory.counts.status.approved"),
  s("stockCount", "cancelled", "neutral", Ban, "inventory.counts.status.cancelled"),
  // inventory/inventory-ui.tsx ADJUSTMENT_STATUS_STYLE
  s("adjustment", "pending", "warning", Hourglass, "inventory.adjustmentStatus.pending"),
  s("adjustment", "applied", "success", CircleCheck, "inventory.adjustmentStatus.applied"),
  s("adjustment", "rejected", "danger", CircleX, "inventory.adjustmentStatus.rejected"),
  // inventory/inventory-ui.tsx STATUS_STYLE
  s("stockLevel", "in", "success", PackageCheck, "inventory.status.in"),
  s("stockLevel", "low", "warning", PackageMinus, "inventory.status.low"),
  s("stockLevel", "out", "danger", PackageX, "inventory.status.out"),
  s("stockLevel", "negative", "danger", TriangleAlert, "inventory.status.negative"),
  // inventory/warranty/warranty-ui.tsx STYLE
  s("warrantyClaim", "received", "info", Inbox, "reports.values.warranty_received"),
  s("warrantyClaim", "with_supplier", "violet", Truck, "reports.values.warranty_with_supplier"),
  s("warrantyClaim", "repaired", "success", Wrench, "reports.values.warranty_repaired"),
  s("warrantyClaim", "replaced", "success", Replace, "reports.values.warranty_replaced"),
  s("warrantyClaim", "refunded", "success", Banknote, "reports.values.warranty_refunded"),
  s("warrantyClaim", "rejected", "danger", CircleX, "reports.values.warranty_rejected"),
  s("warrantyClaim", "returned", "neutral", Undo2, "reports.values.warranty_returned"),
  // products/product-form.tsx: a product's status
  s("product", "active", "success", CircleCheck, "admin.productForm.status.active"),
  s("product", "draft", "neutral", FilePen, "admin.productForm.status.draft"),
  s("product", "archived", "neutral", Archive, "catalog.products.status.archived"),

  // ---- Customers and marketing ------------------------------------------------------------------------------
  // customers/customer-detail.tsx, customer-list-content.tsx
  s("customer", "active", "success", CircleCheck, "customers.status.active"),
  s("customer", "archived", "neutral", Archive, "customers.status.archived"),
  // lib/customers/complaint-types.ts STATUS_TONES
  s("complaint", "open", "warning", CircleDot, "customers.complaints.status.open"),
  s("complaint", "in_progress", "info", CircleEllipsis, "customers.complaints.status.in_progress"),
  s("complaint", "resolved", "success", CircleCheck, "customers.complaints.status.resolved"),
  s("complaint", "closed", "neutral", Lock, "customers.complaints.status.closed"),
  // lib/customers/complaint-types.ts PRIORITY_TONES
  s("complaintPriority", "low", "neutral", ArrowDown, "customers.complaints.priority.low"),
  s("complaintPriority", "normal", "neutral", Minus, "customers.complaints.priority.normal"),
  s("complaintPriority", "high", "danger", ArrowUp, "customers.complaints.priority.high"),
  // customers/follow-ups/follow-up-list.tsx
  s("followUp", "open", "info", CircleDot, "customers.followUps.status.open"),
  s("followUp", "done", "success", CircleCheck, "customers.followUps.status.done"),
  s("followUp", "cancelled", "neutral", Ban, "customers.followUps.status.cancelled"),
  // customers/contracts/contract-ui.tsx STATUS_TONES
  s("contract", "draft", "neutral", FilePen, "customers.contracts.status.draft"),
  s("contract", "active", "success", CircleCheck, "customers.contracts.status.active"),
  s("contract", "expired", "neutral", CalendarX, "customers.contracts.status.expired"),
  s("contract", "archived", "neutral", Archive, "customers.contracts.status.archived"),
  // customers/tabs/messages-tab.tsx STATUS_TONE
  s("customerMessage", "queued", "neutral", Clock, "customers.messages.status.queued"),
  s("customerMessage", "sent", "info", Send, "customers.messages.status.sent"),
  s("customerMessage", "delivered", "success", MailCheck, "customers.messages.status.delivered"),
  s("customerMessage", "failed", "danger", MailX, "customers.messages.status.failed"),
  s("customerMessage", "cancelled", "neutral", Ban, "customers.messages.status.cancelled"),
  // customers/marketing-card.tsx STATE_TONE
  s("consent", "not_asked", "neutral", CircleHelp, "customers.marketing.states.not_asked"),
  s("consent", "subscribed", "success", BellRing, "customers.marketing.states.subscribed"),
  s("consent", "unsubscribed", "warning", BellOff, "customers.marketing.states.unsubscribed"),
  s("consent", "invalid", "danger", TriangleAlert, "customers.marketing.states.invalid"),
  // marketing/campaigns/campaign-labels.ts CAMPAIGN_STATUS_TONE
  s("campaign", "draft", "neutral", FilePen, "marketing.campaigns.status.draft"),
  s("campaign", "scheduled", "cyan", CalendarClock, "marketing.campaigns.status.scheduled"),
  s("campaign", "sending", "info", Loader, "marketing.campaigns.status.sending"),
  s("campaign", "paused", "warning", CirclePause, "marketing.campaigns.status.paused"),
  s("campaign", "sent", "success", CircleCheck, "marketing.campaigns.status.sent"),
  s("campaign", "cancelled", "neutral", Ban, "marketing.campaigns.status.cancelled"),
  s("campaign", "awaiting_approval", "warning", Hourglass, "marketing.campaigns.status.awaiting_approval"),
  s("campaign", "approved", "info", BadgeCheck, "marketing.campaigns.status.approved"),
  s("campaign", "rejected", "danger", CircleX, "marketing.campaigns.status.rejected"),
  // marketing/campaigns/campaign-labels.ts RECIPIENT_STATUS_TONE
  s("campaignRecipient", "pending", "neutral", CircleDashed, "marketing.campaigns.recipientStatus.pending"),
  s("campaignRecipient", "queued", "neutral", Clock, "marketing.campaigns.recipientStatus.queued"),
  s("campaignRecipient", "skipped", "warning", SkipForward, "marketing.campaigns.recipientStatus.skipped"),
  s("campaignRecipient", "sent", "info", Send, "marketing.campaigns.recipientStatus.sent"),
  s("campaignRecipient", "delivered", "success", MailCheck, "marketing.campaigns.recipientStatus.delivered"),
  s("campaignRecipient", "failed", "danger", MailX, "marketing.campaigns.recipientStatus.failed"),
  // marketing/coupons/coupons-content.tsx STATUS_STYLE
  s("coupon", "active", "success", CircleCheck, "marketing.coupons.status.active"),
  s("coupon", "scheduled", "cyan", CalendarClock, "marketing.coupons.status.scheduled"),
  s("coupon", "expired", "neutral", CalendarX, "marketing.coupons.status.expired"),
  s("coupon", "used_up", "neutral", TicketX, "marketing.coupons.status.used_up"),
  s("coupon", "inactive", "neutral", CircleOff, "marketing.coupons.status.inactive"),
  // settings/delivery-logs/delivery-log-table.tsx BADGE_CLASS: a message the platform sent for the business
  s("messageLog", "queued", "neutral", Clock, "deliveryLogs.status.queued"),
  s("messageLog", "sending", "info", Loader, "deliveryLogs.status.sending"),
  s("messageLog", "retrying", "warning", RefreshCw, "deliveryLogs.status.retrying"),
  s("messageLog", "sent", "info", Send, "deliveryLogs.status.sent"),
  s("messageLog", "delivered", "success", MailCheck, "deliveryLogs.status.delivered"),
  s("messageLog", "undelivered", "danger", MailX, "deliveryLogs.status.undelivered"),
  s("messageLog", "failed", "danger", TriangleAlert, "deliveryLogs.status.failed"),
  s("messageLog", "cancelled", "neutral", Ban, "deliveryLogs.status.cancelled"),

  // ---- Accounting ---------------------------------------------------------------------------------------------
  // accounting/budgets.tsx StatusBadge
  s("budget", "draft", "neutral", FilePen, "accounting.budgets.status.draft"),
  s("budget", "active", "success", CircleCheck, "accounting.budgets.status.active"),
  s("budget", "closed", "neutral", Lock, "accounting.budgets.status.closed"),
  // accounting/journal-detail.tsx: a journal that reverses another
  s("journal", "reversal", "neutral", Undo2, "accounting.journals.reversal"),
  // accounting/journal-approvals.tsx StatusBadge
  s("journalApproval", "waiting", "warning", Hourglass, "accounting.approvals.status.waiting"),
  s("journalApproval", "approved", "success", CircleCheck, "accounting.approvals.status.approved"),
  s("journalApproval", "rejected", "danger", CircleX, "accounting.approvals.status.rejected"),
  s("journalApproval", "withdrawn", "neutral", Ban, "accounting.approvals.status.withdrawn"),
  // accounting/fiscal-periods.tsx
  s("period", "closed", "neutral", Lock, "accounting.periods.statusClosed"),
  s("period", "reopened", "warning", LockOpen, "accounting.periods.statusReopened"),

  // ---- People -------------------------------------------------------------------------------------------------
  // staff/staff-list-content.tsx statusLabels
  s("staffMember", "active", "success", CircleCheck, "team.status.active"),
  s("staffMember", "invited", "warning", Mail, "team.status.invited"),
  s("staffMember", "suspended", "danger", UserX, "team.status.suspended"),
  // hr/employees/employee-ui.tsx EmployeeStatusBadge
  s("employee", "active", "success", UserCheck, "hr.employees.status.active"),
  s("employee", "ended", "neutral", UserMinus, "hr.employees.status.ended"),
  // hr/leave/leave-ui.tsx STATUS_TONE
  s("leave", "pending", "warning", Hourglass, "hr.leave.status.pending"),
  s("leave", "approved", "success", CircleCheck, "hr.leave.status.approved"),
  s("leave", "rejected", "danger", CircleX, "hr.leave.status.rejected"),
  s("leave", "cancelled", "neutral", Ban, "hr.leave.status.cancelled"),
  // hr/claims/claim-ui.tsx STATUS_TONE: an expense claim
  s("claim", "draft", "neutral", FilePen, "hr.claims.status.draft"),
  s("claim", "pending", "warning", Hourglass, "hr.claims.status.pending"),
  s("claim", "approved", "info", BadgeCheck, "hr.claims.status.approved"),
  s("claim", "paid", "success", CircleCheck, "hr.claims.status.paid"),
  s("claim", "rejected", "danger", CircleX, "hr.claims.status.rejected"),
  s("claim", "cancelled", "neutral", Ban, "hr.claims.status.cancelled"),
  // hr/payroll/pay-run-ui.tsx RUN_STATUS_BADGE (dashboard/hr-widgets.tsx RUN_TONE)
  s("payrollRun", "draft", "neutral", FilePen, "hr.payRuns.status.draft"),
  s("payrollRun", "in_review", "warning", Eye, "hr.payRuns.status.in_review"),
  s("payrollRun", "approved", "info", BadgeCheck, "hr.payRuns.status.approved"),
  s("payrollRun", "part_paid", "warning", CircleDashed, "hr.payRuns.status.part_paid"),
  s("payrollRun", "paid", "success", CircleCheck, "hr.payRuns.status.paid"),
  s("payrollRun", "void", "danger", CircleSlash, "hr.payRuns.status.void"),
  // hr/payroll/pay-run-ui.tsx LINE_STATUS_BADGE: one person's line of a run (a payslip)
  s("payslip", "unpaid", "warning", CircleAlert, "hr.payRuns.lineStatus.unpaid"),
  s("payslip", "part_paid", "warning", CircleDashed, "hr.payRuns.lineStatus.part_paid"),
  s("payslip", "paid", "success", CircleCheck, "hr.payRuns.lineStatus.paid"),
  // hr/payroll/pay-change-ui.tsx STATUS_BADGE
  s("payChange", "draft", "neutral", FilePen, "hr.payChanges.status.draft"),
  s("payChange", "pending", "warning", Hourglass, "hr.payChanges.status.pending"),
  s("payChange", "approved", "info", BadgeCheck, "hr.payChanges.status.approved"),
  s("payChange", "rejected", "danger", CircleX, "hr.payChanges.status.rejected"),
  s("payChange", "applied", "success", CircleCheck, "hr.payChanges.status.applied"),
  s("payChange", "cancelled", "neutral", Ban, "hr.payChanges.status.cancelled"),
  // hr/payroll/advances-tab.tsx STATUS_BADGE
  s("advance", "open", "info", CircleEllipsis, "hr.advances.status.open"),
  s("advance", "recovered", "success", CircleCheck, "hr.advances.status.recovered"),
  s("advance", "written_off", "warning", CircleMinus, "hr.advances.status.written_off"),
  s("advance", "reversed", "danger", Undo2, "hr.advances.status.reversed"),
  // hr/payroll/tax-tab.tsx STATUS_BADGE
  s("taxYear", "draft", "neutral", FilePen, "hr.tax.status.draft"),
  s("taxYear", "active", "success", CircleCheck, "hr.tax.status.active"),
  s("taxYear", "closed", "neutral", Lock, "hr.tax.status.closed"),
  // hr/payroll/variable-pay-entries.tsx STATUS_BADGE
  s("variablePay", "pending", "warning", Hourglass, "hr.variablePay.status.pending"),
  s("variablePay", "applied", "success", CircleCheck, "hr.variablePay.status.applied"),
  s("variablePay", "cancelled", "neutral", Ban, "hr.variablePay.status.cancelled"),
  // hr/attendance/attendance-ui.tsx STATUS_TONE: a person's day
  s("attendance", "present", "success", UserCheck, "hr.attendance.status.present"),
  s("attendance", "absent", "danger", UserX, "hr.attendance.status.absent"),
  s("attendance", "on_leave", "info", TreePalm, "hr.attendance.status.on_leave"),
  s("attendance", "holiday", "violet", PartyPopper, "hr.attendance.status.holiday"),
  s("attendance", "off", "neutral", Moon, "hr.attendance.status.off"),
  s("attendance", "not_in", "warning", Clock, "hr.attendance.status.not_in"),
  s("attendance", "upcoming", "neutral", CalendarClock, "hr.attendance.status.upcoming"),
  s("attendance", "not_employed", "neutral", CircleOff, "hr.attendance.status.not_employed"),
  // hr/attendance/attendance-ui.tsx APPROVAL_FALLBACK: a timesheet's hours
  s("timesheet", "none", "neutral", CircleDashed, "hr.timesheets.approval.none"),
  s("timesheet", "pending", "warning", Hourglass, "hr.timesheets.approval.pending"),
  s("timesheet", "partial", "warning", CircleEllipsis, "hr.timesheets.approval.partial"),
  s("timesheet", "approved", "success", CircleCheck, "hr.timesheets.approval.approved"),
  // hr/approvals/approval-ui.tsx APPROVAL_STATUS_BADGE: one step of an approval chain
  s("approval", "waiting", "neutral", Clock, "hr.approvals.status.waiting"),
  s("approval", "pending", "warning", Hourglass, "hr.approvals.status.pending"),
  s("approval", "approved", "success", CircleCheck, "hr.approvals.status.approved"),
  s("approval", "rejected", "danger", CircleX, "hr.approvals.status.rejected"),
  s("approval", "returned", "info", Undo2, "hr.approvals.status.returned"),
  s("approval", "skipped", "neutral", SkipForward, "hr.approvals.status.skipped"),
  s("approval", "cancelled", "neutral", Ban, "hr.approvals.status.cancelled"),
  // hr/performance/appraisal-ui.tsx APPRAISAL_STATUS_BADGE
  s("appraisal", "self", "warning", PenLine, "hr.appraisals.status.self"),
  s("appraisal", "manager", "warning", ClipboardList, "hr.appraisals.status.manager"),
  s("appraisal", "hr", "info", Building2, "hr.appraisals.status.hr"),
  s("appraisal", "shared", "info", Share2, "hr.appraisals.status.shared"),
  s("appraisal", "acknowledged", "success", CircleCheck, "hr.appraisals.status.acknowledged"),
  // hr/performance/appraisal-ui.tsx CYCLE_STATUS_BADGE
  s("appraisalCycle", "draft", "neutral", FilePen, "hr.appraisals.cycleStatus.draft"),
  s("appraisalCycle", "open", "info", LockOpen, "hr.appraisals.cycleStatus.open"),
  s("appraisalCycle", "closed", "neutral", Lock, "hr.appraisals.cycleStatus.closed"),
  // hr/performance/appraisal-ui.tsx TRAINING_STATE_BADGE
  s("training", "valid", "success", ShieldCheck, "hr.trainings.state.valid"),
  s("training", "expiring", "warning", CalendarClock, "hr.trainings.state.expiring"),
  s("training", "expired", "danger", CalendarX, "hr.trainings.state.expired"),
  s("training", "missing", "danger", CircleAlert, "hr.trainings.state.missing"),
  // hr/employee/probation-card.tsx
  s("probation", "none", "neutral", CircleDashed, "hr.probation.status.none"),
  s("probation", "on_probation", "info", Timer, "hr.probation.status.on_probation"),
  s("probation", "extended", "warning", CalendarClock, "hr.probation.status.extended"),
  s("probation", "confirmed", "success", BadgeCheck, "hr.probation.status.confirmed"),
  s("probation", "failed", "danger", CircleX, "hr.probation.status.failed"),
  // hr/recruitment/openings-tab.tsx
  s("jobOpening", "open", "info", CircleDot, "hr.recruitment.openings.statuses.open"),
  s("jobOpening", "on_hold", "warning", CirclePause, "hr.recruitment.openings.statuses.on_hold"),
  s("jobOpening", "closed", "neutral", Lock, "hr.recruitment.openings.statuses.closed"),
  // hr/recruitment/recruitment-ui.tsx CandidateStatusBadge
  s("candidate", "active", "info", CircleEllipsis, "hr.recruitment.status.active"),
  s("candidate", "hired", "success", UserCheck, "hr.recruitment.status.hired"),
  s("candidate", "rejected", "danger", UserX, "hr.recruitment.status.rejected"),
  // hr/employee/shifts-tab.tsx: a rostered shift
  s("shift", "draft", "neutral", FilePen, "hr.roster.status.draft"),
  s("shift", "published", "success", CircleCheck, "hr.roster.status.published"),
  s("shift", "cancelled", "neutral", Ban, "hr.roster.status.cancelled"),
  // hr/roster/open-shifts.tsx STATUS_CLASS
  s("openShift", "draft", "neutral", FilePen, "hr.openShifts.status.draft"),
  s("openShift", "posted", "info", Megaphone, "hr.openShifts.status.posted"),
  s("openShift", "filled", "success", UserCheck, "hr.openShifts.status.filled"),
  s("openShift", "cancelled", "neutral", Ban, "hr.openShifts.status.cancelled"),
  // hr/roster/open-shifts.tsx CLAIM_FALLBACK: someone asking for an open shift
  s("openShiftClaim", "asked", "warning", Hand, "hr.openShifts.claims.asked"),
  s("openShiftClaim", "assigned", "success", CircleCheck, "hr.openShifts.claims.assigned"),
  s("openShiftClaim", "declined", "danger", CircleX, "hr.openShifts.claims.declined"),
  s("openShiftClaim", "withdrawn", "neutral", Undo2, "hr.openShifts.claims.withdrawn"),
  // hr/roster/swap-requests.tsx STATUS_CLASS
  s("shiftSwap", "pending", "warning", Hourglass, "hr.swaps.status.pending"),
  s("shiftSwap", "accepted", "info", Handshake, "hr.swaps.status.accepted"),
  s("shiftSwap", "approved", "success", CircleCheck, "hr.swaps.status.approved"),
  s("shiftSwap", "rejected", "danger", CircleX, "hr.swaps.status.rejected"),
  s("shiftSwap", "cancelled", "neutral", Ban, "hr.swaps.status.cancelled"),
  // my-work/availability-tab.tsx STATUS_CLASS
  s("availability", "pending", "warning", Hourglass, "hr.availability.status.pending"),
  s("availability", "approved", "success", CircleCheck, "hr.availability.status.approved"),
  s("availability", "rejected", "danger", CircleX, "hr.availability.status.rejected"),

  // ---- Devices and exports -------------------------------------------------------------------------------------------
  // lib/devices/devices-view.ts STATUS_BADGE
  s("device", "pending", "warning", Hourglass, "devices.list.status.pending"),
  s("device", "paired", "success", Link, "devices.list.status.paired"),
  s("device", "revoked", "danger", Unlink, "devices.list.status.revoked"),
  // lib/data-export/export-view.ts EXPORT_BADGE
  s("dataExport", "queued", "neutral", Clock, "dataExport.list.status.queued"),
  s("dataExport", "running", "info", Loader, "dataExport.list.status.running"),
  s("dataExport", "ready", "success", Download, "dataExport.list.status.ready"),
  s("dataExport", "failed", "danger", TriangleAlert, "dataExport.list.status.failed"),
  s("dataExport", "expired", "neutral", CalendarX, "dataExport.list.status.expired"),
  // ---- Restaurant ---------------------------------------------------------------------------------------------
  // pos/restaurant/floor-view.tsx STATE_STYLE: a table on the floor
  s("table", "free", "success", CircleCheck, "restaurant.till.states.free"),
  s("table", "seated", "info", Armchair, "restaurant.till.states.seated"),
  s("table", "ordering", "warning", NotebookPen, "restaurant.till.states.ordering"),
  s("table", "served", "cyan", ChefHat, "restaurant.till.states.served"),
  s("table", "ready", "violet", BellRing, "restaurant.till.states.ready"),
  s("table", "clearing", "neutral", SprayCan, "restaurant.till.states.clearing"),
  // restaurant/kitchen-display/ticket-card.tsx: a kitchen ticket
  s("kitchenTicket", "new", "info", Inbox, "restaurant.till.kitchenTickets.status.new"),
  s("kitchenTicket", "accepted", "info", Check, "restaurant.kitchen.accepted"),
  s("kitchenTicket", "preparing", "info", ChefHat, "restaurant.till.kitchenTickets.status.preparing"),
  s("kitchenTicket", "ready", "violet", BellRing, "restaurant.till.kitchenTickets.status.ready"),
  s("kitchenTicket", "served", "success", HandPlatter, "restaurant.till.kitchenTickets.status.served"),
  s("kitchenTicket", "void", "danger", CircleSlash, "restaurant.till.kitchenTickets.status.void"),
  // restaurant/kitchen-display/ticket-card.tsx WAIT_STYLE: how long a ticket has waited
  s("ticketWait", "fresh", "neutral", Clock, "glowUp.status.ticketWait.fresh"),
  s("ticketWait", "late", "warning", Timer, "glowUp.status.ticketWait.late"),
  s("ticketWait", "overdue", "danger", AlarmClock, "restaurant.kitchen.alerts.overdue"),
  // restaurant/reservations-content.tsx STATUS_VARIANT (customers/portal/portal-bookings.tsx says "Did not come")
  s("reservation", "booked", "cyan", CalendarCheck, "restaurant.reservations.statuses.booked"),
  s("reservation", "seated", "info", Armchair, "restaurant.reservations.statuses.seated"),
  s("reservation", "cancelled", "neutral", Ban, "restaurant.reservations.statuses.cancelled"),
  s("reservation", "no_show", "danger", UserX, "restaurant.reservations.statuses.no_show"),
  // restaurant/deliveries/deliveries-board.tsx: a delivery or pickup order
  s("delivery", "received", "info", Inbox, "restaurant.till.delivery.statuses.received"),
  s("delivery", "preparing", "info", ChefHat, "restaurant.till.delivery.statuses.preparing"),
  s("delivery", "ready", "violet", BellRing, "restaurant.till.delivery.statuses.ready"),
  s("delivery", "out_for_delivery", "info", Bike, "restaurant.till.delivery.statuses.out_for_delivery"),
  s("delivery", "delivered", "success", PackageCheck, "restaurant.till.delivery.statuses.delivered"),
  s("delivery", "failed", "danger", TriangleAlert, "restaurant.till.delivery.statuses.failed"),
  s("delivery", "cancelled", "neutral", Ban, "restaurant.till.delivery.statuses.cancelled"),

  // B10: a feature or module the shop has switched on or off. Off is neutral (a normal choice, not a warning); warning
  // is for what is blocked and danger for a problem.
  s("feature", "on", "success", CircleCheck, "glowUp.status.feature.on"),
  s("feature", "off", "neutral", CircleOff, "glowUp.status.feature.off"),
] as const;

type Row = (typeof STATUS_ROWS)[number];

/** Every domain the registry knows. */
export type StatusDomain = Row["domain"];

/** A domain's states. */
export type StatusState<D extends StatusDomain> = Extract<Row, { domain: D }>["state"];

/** Domain, then state, then its look and word. */
export type StatusRegistry = { readonly [D in StatusDomain]: { readonly [S in StatusState<D>]: StatusEntry } };

function registryOf(rows: readonly StatusRow[]): StatusRegistry {
  const registry: Record<string, Record<string, StatusEntry>> = {};
  for (const { domain, state, family, icon, labelKey } of rows) {
    (registry[domain] ??= {})[state] = { family, icon, labelKey };
  }
  return registry as StatusRegistry;
}

export const STATUS_REGISTRY: StatusRegistry = registryOf(STATUS_ROWS);

/** The domains, in the registry's order. */
export const STATUS_DOMAINS = Object.keys(STATUS_REGISTRY) as StatusDomain[];

/** What a state the registry does not know shows: neutral, a dashed circle, "Unknown". */
export const UNKNOWN_STATUS: StatusEntry = { family: "neutral", icon: CircleDashed, labelKey: "glowUp.status.unknown" };

/**
 * A state's look and word. A state the domain does not list (a new one from a newer server, a typo, null) falls
 * back to `UNKNOWN_STATUS`, so a badge always draws.
 */
export function statusOf<D extends StatusDomain>(domain: D, state: StatusState<D> | (string & {}) | null | undefined): StatusEntry {
  if (state === null || state === undefined) return UNKNOWN_STATUS;
  const states = STATUS_REGISTRY[domain] as Readonly<Record<string, StatusEntry>> | undefined;
  return (states && Object.hasOwn(states, state) ? states[state] : undefined) ?? UNKNOWN_STATUS;
}

/** Whether the domain lists the state. */
export function isKnownStatus<D extends StatusDomain>(domain: D, state: string | null | undefined): state is StatusState<D> {
  if (state === null || state === undefined) return false;
  const states = STATUS_REGISTRY[domain] as Readonly<Record<string, StatusEntry>> | undefined;
  return states !== undefined && Object.hasOwn(states, state);
}

/** A state's four class names (solid, ink, soft, line), whole. */
export function statusClasses<D extends StatusDomain>(domain: D, state: StatusState<D> | (string & {}) | null | undefined): StatusClasses {
  return STATUS_CLASSES[statusOf(domain, state).family];
}

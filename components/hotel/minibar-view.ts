/**
 * HC lane D (D-813): the wire's shapes of the minibar and the night audit's status and reviews
 * (packages/contracts/src/routes/hotel-daily.ts); money and quantities as decimal strings.
 */

import type { NightAuditRun } from "./front-office-view";

export interface MinibarItem {
  id: string;
  roomTypeId: string;
  productId: string;
  variantId: string | null;
  name: string;
  kind: "minibar" | "supply";
  parLevel: string;
  unitPrice: string;
  ownPrice: string | null;
  sortOrder: number;
}

export interface MinibarCountLine {
  itemId: string;
  productId: string;
  variantId: string | null;
  name: string;
  kind: "minibar" | "supply";
  quantity: string;
  unitPrice: string;
  amount: string;
}

export interface MinibarCount {
  id: string;
  reservationId: string;
  roomId: string;
  source: "check_out" | "stay_over";
  taskId: string | null;
  status: "counted" | "posted" | "void";
  tag: string;
  lines: MinibarCountLine[];
  total: string;
  folioId: string | null;
  postedAt: string | null;
  createdAt: string;
}

export interface MinibarSheet {
  reservationId: string;
  number: string;
  status: string;
  rooms: Array<{
    roomId: string;
    roomNumber: string;
    roomType: string;
    reservationRoomId: string;
    items: Array<MinibarItem & { prefill: number }>;
    checkOut: MinibarCount | null;
    stayOvers: MinibarCount[];
  }>;
}

export interface NightAuditStatus {
  lastNight: string | null;
  lastRun: NightAuditRun | null;
  dueNight: string;
  behind: number;
  failedRuns: number;
  openReviews: number;
  /** Hotel port T2 (B7): the outside cron's last port-jobs call; `stale` when it never ran or not for 26 hours. */
  scheduler?: { lastRunAt: string | null; stale: boolean };
}

export interface AuditReview {
  id: string;
  reservationId: string;
  number: string;
  bookerName: string;
  arrival: string;
  departure: string;
  bookingStatus: string;
  locationId: string;
  auditNight: string;
  status: "open" | "resolved";
  decision: "no_show" | "keep" | "closed" | null;
  note: string | null;
  decidedAt: string | null;
  createdAt: string;
}

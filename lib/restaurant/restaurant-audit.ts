import type { AuditResource } from "@/config/audit.config";

/** The Activity log resource each restaurant set-up record is written under (the same names Posmic uses). */
export const RESTAURANT_AUDIT = {
  /** Floors, sections, tables and their QR codes: the branch's layout. */
  floor: "restaurantFloor",
  station: "kitchenStation",
  modifierGroup: "modifierGroup",
  /** A kitchen ticket re-fired or rushed (kitchen-refire.ts). */
  kitchenTicket: "kitchenTicket",
} as const satisfies Record<string, AuditResource>;

import type { LocationScope } from "@/lib/access/scope";
import type { AuditContext } from "@/lib/audit";
import type { PosOperator } from "@/lib/pos/operator";

/**
 * Who changes a restaurant's set-up (RST1, D-325): the person, the branches they work at (a branch
 * outside them is refused as a 403), and their audit context. The API builds it from the session;
 * the right to do so (`restaurant.manage`) is the route's.
 */
export interface RestaurantActor {
  userId: string;
  scope: LocationScope;
  audit: AuditContext;
}

/**
 * Who works a tab or a kitchen ticket (RST3, D-328): the person at the till or the waiter's device,
 * with their own rights (a switched-in cashier's, not the session's), the account signed in, their
 * audit context, and the actor recorded on the tab and its sale (a member, or a cashier at a paired
 * till).
 */
export interface TabActor {
  operator: PosOperator;
  sessionUserId: string;
  audit: AuditContext;
  /** CG-34 (D-468): `system` when nobody did it (a QR order straight to the kitchen, as Settings → Restaurant says). */
  actor: { kind: "member" | "operator" | "system"; id: string };
  /**
   * W7.T3 (F3, table-ownership): the register the write comes from, the till's `X-Register-Id`; only
   * a tab's owning register writes to it. Null or absent: a writer at no till, which only a manager
   * (`restaurant.manage`) is, as an audited owner override (tab-store.ts `assertTabWriteAccess`).
   */
  registerId?: string | null;
}

/** The unique index or constraint a write ran into (SQLSTATE 23505), else null. */
export function uniqueClashOf(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current && typeof current === "object"; depth += 1) {
    const { code, constraint } = current as { code?: unknown; constraint?: unknown };
    if (code === "23505") return typeof constraint === "string" ? constraint : "";
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

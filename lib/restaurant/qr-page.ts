import "server-only";

import { qrMenuAt, type QrMenu } from "./qr-menu";
import { restaurantOn } from "./restaurant-switch";
import { openCallsOfTable, type GuestCallView } from "./table-calls";
import { tableOfQrToken } from "./table-qr";
import { blockIsActive } from "./table-state";
import { db } from "@/lib/pg/client";
import { rstTables } from "@/lib/pg/schema";
import { eq } from "drizzle-orm";

/**
 * CG-34 (D-468): what a guest's page reads from the table's code: the table and its branch by name, the branch's QR
 * menu, and the table's open calls (so a page opened again shows "the waiter is coming"). Nothing else of the business.
 * A code that opens nothing (unknown, replaced, a table switched off) answers `{ valid: false }`, all alike; so does a
 * shop whose restaurant is off. `blocked` says staff paused the table's ordering (never why).
 */

export type GuestQrPage =
  | { valid: false }
  | {
      valid: true;
      table: { name: string; blocked: boolean };
      branch: { name: string };
      menu: QrMenu;
      calls: GuestCallView[];
    };

export async function guestQrPage(token: unknown, options: { now?: Date } = {}): Promise<GuestQrPage> {
  const now = options.now ?? new Date();
  const table = await tableOfQrToken(token);
  if (!table || !(await restaurantOn())) return { valid: false };
  const [selection, calls, block] = await Promise.all([
    qrMenuAt(table.locationId, { now }),
    openCallsOfTable(table),
    db.select({ blockedReason: rstTables.blockedReason, blockedUntil: rstTables.blockedUntil }).from(rstTables).where(eq(rstTables._id, table.id)).limit(1),
  ]);
  return {
    valid: true,
    table: { name: table.name, blocked: block[0] ? blockIsActive(block[0], now) : false },
    branch: { name: table.branchName },
    menu: selection.menu,
    calls,
  };
}

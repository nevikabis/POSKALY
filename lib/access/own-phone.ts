import "server-only";

import { eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { users } from "@/lib/pg/schema";

/**
 * The signed-in person's own number (N1: where their text notifications go)
 * and the number they proved for recovery (G8), as stored; null for no account.
 */
export async function ownPhoneContact(userId: string): Promise<{ phone?: string; phoneVerified?: string } | null> {
  const [row] = await getDb()
    .select({ phone: users.phone, phoneVerified: users.phoneVerified })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!row) return null;
  return {
    ...(row.phone !== null ? { phone: row.phone } : {}),
    ...(row.phoneVerified !== null ? { phoneVerified: row.phoneVerified } : {}),
  };
}

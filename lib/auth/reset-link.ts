import "server-only";

import { eq } from "drizzle-orm";
import { sendAccountAccessEmail } from "@/lib/auth/account-access";
import { getDb } from "@/lib/pg/client";
import { users } from "@/lib/pg/schema";

/**
 * "Forgot password?" by email, after the answer has gone: the route says the
 * same whether or not the address has an account, so the lookup and the
 * email happen here, later.
 */
export async function sendPasswordResetLink(email: string, locale: string | null): Promise<void> {
  // The address exactly as given: the route has already trimmed and lowercased it.
  const [user] = await getDb().select({ _id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  if (!user) return;

  // An account with a password gets a reset; one without (invited, never set
  // one) is asked to set its first — an hour's link either way, since the
  // holder asked for it just now. A suspended account gets nothing: the
  // service refuses it.
  const result = await sendAccountAccessEmail({
    userId: String(user._id),
    locale,
    delivery: "outbox",
    selfService: true,
  });
  if (result.status === "unconfigured") {
    console.error("Email is not enabled. Cannot send password reset email.");
  } else if (result.status === "failed") {
    console.error("Failed to send password reset email.");
  }
}

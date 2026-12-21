import "server-only";

import { auth } from "@/lib/auth/auth";
import type { PasswordContext } from "@/lib/auth/password-policy";

/**
 * Who a new password belongs to, for `checkPasswordPolicy`'s "not your own
 * name, email or the store name" rule. Each entry point says what it knows:
 * the person's email and name, their user id, the session's headers, or the
 * reset link's token (looked at, never spent). The store name is always read
 * fresh, because the install wizard writes it moments before it creates the
 * owner.
 *
 * Never throws: a lookup that fails only leaves that field out, and the
 * password is still checked against everything else.
 */
export async function passwordContextFor(who: {
  email?: string | null;
  name?: string | null;
  userId?: string | null;
  headers?: Headers;
  resetToken?: string | null;
}): Promise<PasswordContext> {
  const context: PasswordContext = { email: who.email, name: who.name };

  try {
    // Loaded here, inside the guard, so a caller whose database cannot load
    // (a unit test's stubbed one) still gets its password checked.
    const [{ eq }, { getDb }, { users }, { verifyPasswordToken }, { readStoredSettings }] = await Promise.all([
      import("drizzle-orm"),
      import("@/lib/pg/client"),
      import("@/lib/pg/schema"),
      import("@/lib/auth/password-tokens"),
      import("@/lib/settings/settings-store"),
    ]);

    let userId = who.userId ?? null;
    if (!userId && who.headers) {
      const session = await auth.api.getSession({ headers: who.headers });
      if (session?.user) {
        context.email ??= session.user.email;
        context.name ??= session.user.name;
      }
    }
    if (!userId && who.resetToken) {
      const reset = await verifyPasswordToken(who.resetToken);
      userId = reset?.userId ? String(reset.userId) : null;
    }
    if (userId && (!context.email || !context.name)) {
      const [user] = await getDb()
        .select({ email: users.email, name: users.name })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      context.email ??= user?.email;
      context.name ??= user?.name;
    }

    // Fresh, past the request's memo: the wizard has just saved it.
    const settings = await readStoredSettings();
    context.storeName = settings?.general?.storeName;
  } catch (error) {
    console.warn("Could not load the password check's context:", error);
  }

  return context;
}

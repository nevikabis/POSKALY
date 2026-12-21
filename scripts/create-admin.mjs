/**
 * pnpm create-admin <email> [password] [name] [--reset-2fa]
 *
 * The owner account without the wizard: for a server set up by hand, or to
 * get back in when the owner's password is lost. An existing account with the
 * email is made the Owner (when no other active owner exists) and put on the
 * Administrator role; a missing one is created. The password is set when
 * given, generated otherwise, and every session of the account is ended.
 * Marks the business installed, so the wizard closes.
 *
 * A given password (argument or ADMIN_PASSWORD) meets the same rules as one
 * typed into the app (Settings → Security, the common-password list, not the
 * person's name or email), and is never the old `.env.example` placeholder
 * `change-me` or one of the published demo passwords.
 *
 * Needs .env (DATABASE_URL, BETTER_AUTH_SECRET) and posify's tables
 * (`pnpm db:migrate`): run through pnpm, which loads it.
 */

import { randomBytes } from "node:crypto";
import { argv, env, exit } from "node:process";

// --reset-2fa: the owner lost the phone with the authenticator app (and the
// backup codes), so a new password alone would still stop at the code step.
const RESET_TWO_FACTOR_FLAG = "--reset-2fa";
const resetTwoFactor = argv.slice(2).includes(RESET_TWO_FACTOR_FLAG);
const positional = argv.slice(2).filter((arg) => arg !== RESET_TWO_FACTOR_FLAG);
const email = positional[0]?.trim().toLowerCase();
// Never trimmed: what is typed is what signs in (spaces included).
const providedPassword = positional[1];
const providedName = positional[2]?.trim();

if (!email || !/.+@.+\..+/.test(email)) {
  console.error(`Usage: pnpm create-admin <email> [password] [name] [${RESET_TWO_FACTOR_FLAG}]`);
  exit(1);
}
if (providedPassword && !/\S/.test(providedPassword)) {
  console.error("The password cannot be only spaces.");
  exit(1);
}
// The placeholder older copies of .env.example shipped, which would otherwise
// become the Owner's real password on every install that kept it.
const PLACEHOLDER_PASSWORD = "change-me";
for (const [source, value] of [["The password", providedPassword], ["ADMIN_PASSWORD", env.ADMIN_PASSWORD]]) {
  if (value && value.trim().toLowerCase() === PLACEHOLDER_PASSWORD) {
    console.error(`${source} is the "${PLACEHOLDER_PASSWORD}" placeholder. Pass a real password, or leave it out to have one generated.`);
    exit(1);
  }
}
if (!env.DATABASE_URL) {
  console.error("Missing DATABASE_URL: run through pnpm create-admin, which loads .env.");
  exit(1);
}

const [{ getDb, closeDb }, { hashPassword }, { OWNER_DEFAULT_ROLE_SLUG }, { ensureSystemRoles, findSystemRole }, schema, { USER_ACCOUNT_STATUS }, { and, eq, ne }] =
  await Promise.all([
    import("@/lib/pg/client"),
    import("better-auth/crypto"),
    import("@/config/permissions.config"),
    import("@/lib/access/system-roles"),
    import("@/lib/pg/schema"),
    import("@/config/app.config"),
    import("drizzle-orm"),
  ]);
const { assertAppTables } = await import("@/lib/install/app-tables");
const { checkPasswordPolicy, normalizePasswordPolicy } = await import("@/lib/auth/password-policy");
const { DEMO_ACCOUNTS } = await import("@/config/demo-credentials");
const { newId } = await import("@/lib/ids");
const { loadSettingsDraft, readStoredSettings } = await import("@/lib/settings/settings-store");
const { authAccounts, authSessions, authTwoFactors, users } = schema;
const db = getDb();

function generatePassword() {
  return randomBytes(18).toString("base64url");
}

/** The account's sign-in row, or undefined without one. */
async function credentialOf(userId) {
  const [row] = await db
    .select({ id: authAccounts.id })
    .from(authAccounts)
    .where(and(eq(authAccounts.userId, userId), eq(authAccounts.providerId, "credential")))
    .limit(1);
  return row;
}

async function setPassword(userId, password) {
  const passwordHash = await hashPassword(password);
  const existing = await credentialOf(userId);
  const now = new Date();
  if (existing) {
    await db.update(authAccounts).set({ password: passwordHash, updatedAt: now }).where(eq(authAccounts.id, existing.id));
  } else {
    await db.insert(authAccounts).values({
      userId,
      providerId: "credential",
      accountId: userId,
      password: passwordHash,
      createdAt: now,
      updatedAt: now,
    });
  }
  await db.delete(authSessions).where(eq(authSessions.userId, userId));
}

try {
  await assertAppTables(db);

  const name = providedName || env.ADMIN_NAME || email.split("@")[0] || "Owner";
  const password = providedPassword || env.ADMIN_PASSWORD || generatePassword();
  const generated = !providedPassword && !env.ADMIN_PASSWORD;

  // A typed password meets the rules the app holds every other password to,
  // checked before anything is written.
  if (!generated) {
    const stored = await readStoredSettings();
    const problem = checkPasswordPolicy(password, normalizePasswordPolicy(stored?.security), {
      email,
      name,
      storeName: stored?.general?.storeName,
    });
    if (problem) throw new Error(`${providedPassword ? "The password" : "ADMIN_PASSWORD"} is refused: ${problem}`);
    if (Object.values(DEMO_ACCOUNTS).some((account) => account.password === password)) {
      throw new Error("That is one of the published demo passwords. Choose your own.");
    }
  }

  await ensureSystemRoles();
  const role = await findSystemRole(OWNER_DEFAULT_ROLE_SLUG);
  if (!role) throw new Error(`The "${OWNER_DEFAULT_ROLE_SLUG}" system role is missing.`);

  const [otherOwner] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.isOwner, true), eq(users.status, USER_ACCOUNT_STATUS.ACTIVE), ne(users.email, email)))
    .limit(1);

  let [user] = await db
    .select({ id: users.id, isOwner: users.isOwner, twoFactorEnabled: users.twoFactorEnabled })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  if (user) {
    [user] = await db
      .update(users)
      .set({ roleId: role._id, status: USER_ACCOUNT_STATUS.ACTIVE, isOwner: user.isOwner || !otherOwner })
      .where(eq(users.id, user.id))
      .returning({ id: users.id, isOwner: users.isOwner, twoFactorEnabled: users.twoFactorEnabled });
    console.log(`✓ ${email} is on the ${role.name} role${user.isOwner ? " and is the Owner" : ""}.`);
  } else {
    // No branches or tills of its own: an Owner works everywhere.
    [user] = await db
      .insert(users)
      .values({
        id: newId(),
        name,
        email,
        emailVerified: true,
        roleId: role._id,
        isOwner: !otherOwner,
        status: USER_ACCOUNT_STATUS.ACTIVE,
        twoFactorEnabled: false,
      })
      .returning({ id: users.id, isOwner: users.isOwner, twoFactorEnabled: users.twoFactorEnabled });
    console.log(`✓ Created ${email} on the ${role.name} role${user.isOwner ? " as the Owner" : ""}.`);
  }
  if (!user.isOwner && otherOwner) {
    console.log("  Another active owner exists, so this account was not made the Owner.");
  }

  if (providedPassword || env.ADMIN_PASSWORD || !(await credentialOf(user.id))) {
    await setPassword(user.id, password);
    console.log(generated ? `✓ Generated password: ${password}\n  Change it after the first sign-in.` : "✓ Password set; every open session was ended.");
  }

  if (resetTwoFactor) {
    // The secret and the backup codes go with it, so the old app's codes and
    // any printed backup code stop working; the owner sets it up again.
    await db.delete(authTwoFactors).where(eq(authTwoFactors.userId, user.id));
    await db.update(users).set({ twoFactorEnabled: false }).where(eq(users.id, user.id));
    await db.delete(authSessions).where(eq(authSessions.userId, user.id));
    console.log("✓ Two-step verification turned off; set it up again from the profile page after signing in.");
  } else if (user.twoFactorEnabled) {
    console.log(`  Two-step verification is still on. Lost the authenticator app and the backup codes? Run again with ${RESET_TWO_FACTOR_FLAG}.`);
  }

  const settings = await loadSettingsDraft();
  if (!settings.data.installedAt) {
    settings.set("installedAt", new Date());
    await settings.save();
    console.log("✓ Marked the business installed; the install wizard is closed.");
  }
} catch (error) {
  console.error(`\n✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await closeDb().catch(() => undefined);
}

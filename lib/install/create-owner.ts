import "server-only";

import { eq } from "drizzle-orm";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";
import { DEMO_ACCOUNTS } from "@/config/demo-credentials";
import { OWNER_DEFAULT_ROLE_SLUG } from "@/config/permissions.config";
import { applyFieldRules, type FieldRule } from "@/lib/access/field-rules";
import { ensureSystemRoles, findSystemRole } from "@/lib/access/system-roles";
import { ValidationError } from "@/lib/api/errors";
import { getActivePasswordPolicy, getAuthContext } from "@/lib/auth/auth";
import { checkPasswordPolicyDetailed, passwordProblemError } from "@/lib/auth/password-policy";
import { passwordContextFor } from "@/lib/auth/password-context";
import { newId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { users } from "@/lib/pg/schema";

/** The published demo logins must never become a real business's owner. */
const DEMO_PASSWORDS: readonly string[] = Object.values(DEMO_ACCOUNTS).map(
  (account) => account.password,
);

/**
 * What the account schema did to the owner's name and email on the way in
 * (models/user.model.ts, as `USER_RULES` in lib/access/team-users.ts keeps
 * them): the wizard takes a name of up to 120 characters, the account 100.
 */
const OWNER_RULES: Record<string, FieldRule> = {
  name: { required: "Name is required", trim: true, maxlength: [100, "Name cannot exceed 100 characters"] },
  email: { required: "Email is required", trim: true, lowercase: true, match: [/^\S+@\S+\.\S+$/, "Please enter a valid email"] },
};

/**
 * The first account: the Owner, who holds every permission whatever role
 * they carry (`resolvePermissions`), on the Administrator preset so the Team
 * page has a role to show. Password through Better Auth's own hasher so the
 * sign-in route verifies it; a half-created owner is removed again, because
 * an owner row without a credential would lock the installer forever.
 */
export async function createInstallOwner(input: {
  name: string;
  email: string;
  password: string;
}): Promise<{ userId: string }> {
  const policy = await getActivePasswordPolicy();
  const problem = checkPasswordPolicyDetailed(input.password, policy, await passwordContextFor({ email: input.email, name: input.name }));
  if (problem) throw passwordProblemError(problem);
  if (DEMO_PASSWORDS.includes(input.password)) {
    throw new ValidationError("That is one of the published demo passwords. Choose your own.");
  }

  await ensureSystemRoles();
  const role = await findSystemRole(OWNER_DEFAULT_ROLE_SLUG);
  if (!role) throw new Error(`The "${OWNER_DEFAULT_ROLE_SLUG}" system role is missing.`);

  const ctx = await getAuthContext();
  const passwordHash = await ctx.password.hash(input.password);

  // No branches or tills of their own (an Owner works everywhere), so no list rows.
  const values = {
    id: newId(),
    name: input.name,
    email: input.email,
    emailVerified: true,
    roleId: role._id,
    isOwner: true,
    status: USER_ACCOUNT_STATUS.ACTIVE,
    twoFactorEnabled: false,
  };
  applyFieldRules(values, OWNER_RULES, { requireAll: true });
  const [owner] = await getDb().insert(users).values(values).returning({ id: users.id });
  const userId = owner!.id;

  try {
    await ctx.internalAdapter.linkAccount({
      userId,
      providerId: "credential",
      accountId: userId,
      password: passwordHash,
    });
  } catch (error) {
    await undoOwner(ctx, userId);
    throw error;
  }

  return { userId };
}

async function undoOwner(ctx: Awaited<ReturnType<typeof getAuthContext>>, userId: string) {
  const results = await Promise.allSettled([
    ctx.internalAdapter.deleteAccounts(userId),
    getDb().delete(users).where(eq(users.id, userId)),
  ]);
  for (const result of results) {
    if (result.status === "rejected") {
      console.error(
        "[install] A half-created owner could not be removed; the installer stays locked until it is:",
        result.reason,
      );
    }
  }
}

import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { isValidId, newId } from "@/lib/ids";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { twoFactor } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  authAccounts,
  authRateLimits,
  authSessions,
  authTwoFactors,
  authVerifications,
  users,
} from "@/lib/pg/schema";
import { readStoredSettings } from "@/lib/settings/settings-store";
import {
  USER_ACCOUNT_STATUS,
  isUserAccountStatus,
  type UserAccountStatus,
} from "@/config/app.config";
import { roleHomePageOf, type RoleHomePage } from "@/lib/access/home-page";
import { roleDashboardFocusOf, type RoleDashboardFocus } from "@/lib/dashboard/widgets";
import { resolvePermissions } from "@/lib/access/permissions";
import { anyRoleRequiresTwoFactor } from "@/lib/access/multi-role";
import { readLiveSessionUser, type LiveSessionUser } from "@/lib/auth/live-session";
import { needsTwoFactorSetup } from "@/lib/auth/access-gates";
import {
  endRefusedSession,
  gateFactsOf,
  loadGateFacts,
  refusalFor,
  signInRefusalError,
} from "@/lib/auth/access-gates-server";
import { CLIENT_IP_HEADER } from "@/lib/api/client-ip";
import { appBaseUrl, isPrivateNetworkHost } from "@/lib/app-url";
import { assertAuthSecret } from "@/lib/auth/auth-secret";
import {
  DEFAULT_PASSWORD_POLICY,
  normalizePasswordPolicy,
  type PasswordPolicy,
} from "@/lib/auth/password-policy";
import { RECENT_SIGN_IN_MS } from "@/lib/auth/recent-sign-in";
import {
  auditSignInRefused,
  auditTwoFactorToggle,
  isAuthAuditPath,
  recordAuthEvent,
  type AuthHookContext,
} from "@/lib/auth/auth-audit";
import {
  isExpectedClient,
  resolveSessionClient,
  sessionClientOf,
  type SessionClient,
  type SessionExpectation,
} from "@/lib/auth/session-audience";
import {
  DEFAULT_SESSION_MAX_AGE_DAYS,
  MAX_SESSION_MAX_AGE_DAYS,
  MIN_SESSION_MAX_AGE_DAYS,
} from "@/lib/security-limits";

/**
 * Better Auth server configuration: email + password on PostgreSQL through
 * the Drizzle adapter, two-factor as an opt-in, and the business's own
 * security settings (session length, password rules) read from the database.
 *
 * Credentials only. There is no sign-up (accounts are made by the install
 * wizard and the Team page), no OAuth and no email verification: everyone
 * who signs in here was invited by someone who already had.
 */

/**
 * Clamp the configured session lifetime.
 *
 * Better Auth turns this straight into a JWT `expiresIn`, so a zero or negative
 * value does not read as "no limit" — it means every session in the store is
 * already expired, including the one belonging to the owner who saved it. The
 * settings API rejects anything outside the range; this is what keeps a
 * database that already holds a bad value able to sign in at all.
 */
export function normalizeSessionMaxAgeDays(value: unknown): number {
  const raw = Number(value);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_SESSION_MAX_AGE_DAYS;
  return Math.min(
    MAX_SESSION_MAX_AGE_DAYS,
    Math.max(MIN_SESSION_MAX_AGE_DAYS, Math.floor(raw)),
  );
}

// Types for settings that can affect auth configuration
interface AuthSecuritySettings {
  sessionMaxAgeDays: number;
  passwordPolicy: PasswordPolicy;
}

// Default security settings (used before DB settings are loaded)
const defaultSecuritySettings: AuthSecuritySettings = {
  sessionMaxAgeDays: DEFAULT_SESSION_MAX_AGE_DAYS,
  passwordPolicy: DEFAULT_PASSWORD_POLICY,
};

/**
 * The sign-in side of the Activity Log (lib/auth/auth-audit.ts): sign-ins, wrong
 * codes at the second step, sign-outs, and the built-in password and session
 * endpoints.
 *
 * A plugin, and listed after `twoFactor()`, because hooks run in that order and
 * the two-factor plugin's after-hook is what turns a password-only sign-in into
 * a pending challenge: it deletes the session it was just handed and clears
 * `newSession`. A `hooks.after` of our own runs before every plugin's, so it
 * would see that half-made session and log a sign-in that never happened.
 */
function activityLog(): BetterAuthPlugin {
  return {
    id: "activity-log",
    hooks: {
      // Sign-out finds its session from the cookie and deletes it, so the user
      // is only known to the after-hook if the session is read first.
      before: [
        {
          matcher: (ctx) => ctx.path === "/sign-out",
          handler: createAuthMiddleware(async (ctx) => {
            await getSessionFromCtx(ctx).catch(() => null);
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => isAuthAuditPath(ctx.path),
          handler: createAuthMiddleware(async (ctx) => {
            await recordAuthEvent(ctx as unknown as AuthHookContext);
          }),
        },
      ],
    },
  };
}

/**
 * No self sign-up. Better Auth serves `/sign-up/email` whenever email and
 * password are on; here it answers 404, so the endpoint reveals nothing — not
 * even that sign-up is a thing that is switched off. Accounts are created by
 * the install wizard and the Team page, through the auth context's own
 * adapter (`lib/auth/auth-credentials.ts`).
 */
function noSelfSignUp(): BetterAuthPlugin {
  return {
    id: "no-self-sign-up",
    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === "/sign-up/email",
          handler: createAuthMiddleware(async () => {
            throw new APIError("NOT_FOUND", { message: "Not found" });
          }),
        },
      ],
    },
  };
}

/**
 * Better Auth's tables, by the model names it asks for (lib/pg/schema/identity.ts
 * names them for posify: `users`, `auth_sessions`, …).
 */
const AUTH_SCHEMA = {
  user: users,
  session: authSessions,
  account: authAccounts,
  verification: authVerifications,
  twoFactor: authTwoFactors,
  rateLimit: authRateLimits,
};

function createAuth(settings?: AuthSecuritySettings) {
  const securitySettings = settings || defaultSecuritySettings;

  // A weak or placeholder secret lets anyone holding a copy of this codebase
  // forge session cookies, so production refuses to start on one.
  assertAuthSecret();

  const baseURL = (process.env.BETTER_AUTH_URL || appBaseUrl()).replace(/\/$/, "");

  // Both env vars are legitimate origins for the same deployment and buyers
  // routinely set only one. Trusting both avoids a same-site request being
  // rejected as cross-origin because the other var carries the real domain.
  const configuredOrigins = Array.from(
    new Set(
      [baseURL, process.env.NEXT_PUBLIC_APP_URL, process.env.BETTER_AUTH_URL]
        .map((origin) => (origin || "").trim())
        .filter(Boolean),
    ),
  );

  /**
   * A request the browser made to the very address it is displaying is
   * trusted as well, as long as that address is a private one.
   *
   * Testing a build from a phone or a second computer means opening it at
   * `http://192.168.1.5:3000`, and running it on this machine means
   * `http://localhost:3000` — two origins, only one of which the env vars
   * can name, so the other's sign-in POST was refused as cross-origin even
   * though it reached the right server. Same-origin requests cannot be
   * cross-site forgery by definition, and the check is narrowed further to
   * hosts that are not routable from the internet (RFC 1918, link-local,
   * loopback), so a public deployment behaves exactly as before: it trusts
   * the origins it was configured with and nothing else.
   *
   * Deliberately not gated on NODE_ENV: `next start` on a laptop runs as
   * production, which is precisely the build a buyer tests across devices
   * before going live.
   */
  const trustedOrigins = (request?: Request) => {
    const origin = request?.headers.get("origin")?.trim();
    if (!origin || configuredOrigins.includes(origin)) return configuredOrigins;
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      return configuredOrigins;
    }
    if (!isPrivateNetworkHost(url.hostname)) return configuredOrigins;
    // Same-origin only: the Host the request arrived on must be the host
    // the page was served from, so a page on another site cannot borrow it.
    const host = request?.headers.get("host")?.trim().toLowerCase();
    return host && host === url.host.toLowerCase()
      ? [...configuredOrigins, origin]
      : configuredOrigins;
  };

  return betterAuth({
    baseURL,
    // Better Auth's own writes are single-row, so its transactions are off;
    // the app's multi-row writes use lib/pg/transaction.ts.
    database: drizzleAdapter(getDb(), {
      provider: "pg",
      schema: AUTH_SCHEMA,
      transaction: false,
    }),

    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false,
      autoSignIn: true,
      // Length is all Better Auth understands; the uppercase/number/special
      // switches are enforced alongside it in the catch-all route.
      minPasswordLength: securitySettings.passwordPolicy.minPasswordLength,
    },

    // Credential stuffing and TOTP brute force both land on these endpoints,
    // and Better Auth's default memory storage is per-process — useless on a
    // multi-instance host. "database" routes the counters through the same
    // adapter configured above, so every instance shares one budget.
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 120,
      customRules: {
        "/sign-in/email": { window: 60, max: 8 },
        "/forget-password": { window: 900, max: 5 },
        "/reset-password": { window: 900, max: 5 },
        "/change-password": { window: 900, max: 5 },
        "/change-email": { window: 900, max: 5 },
        // 6 digits is 1e6 possibilities; without a dedicated bucket the
        // generic allowance makes an online guessing attack practical.
        "/two-factor/verify-totp": { window: 300, max: 6 },
        "/two-factor/verify-backup-code": { window: 900, max: 5 },
        "/two-factor/send-otp": { window: 900, max: 5 },
        "/two-factor/verify-otp": { window: 300, max: 6 },
      },
    },

    // The rate limits above key on the client's address. Better Auth's own
    // reading of X-Forwarded-For gives up on a chain of more than one address,
    // so behind a CDN and a proxy every visitor shared one sign-in bucket.
    // proxy.ts resolves the address from the right of the chain
    // (lib/api/client-ip.ts) and records it here; every /api/auth request
    // passes through it, and a client-sent value is overwritten.
    advanced: {
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      // Every id posify stores is 24 hex characters (lib/ids.ts);
      // the auth tables' keys are `varchar(24)`, too short for Better Auth's own.
      database: { generateId: () => newId() },
    },

    session: {
      expiresIn: 60 * 60 * 24 * securitySettings.sessionMaxAgeDays,
      updateAge: 60 * 60 * 24, // Update session every 24 hours
      // What Better Auth calls a fresh session: the same ten minutes as every
      // "sign in again first" change here (lib/auth/recent-sign-in.ts).
      freshAge: RECENT_SIGN_IN_MS / 1000,
      cookieCache: {
        enabled: true,
        maxAge: 60 * 5, // 5 minutes
      },
      additionalFields: {
        // The session's audience (lib/auth/session-audience.ts), set by the
        // session hook below. No default: Better Auth applies defaults after
        // the fields it carries over when it re-mints a session (enabling
        // two-factor, changing the password), so one would overwrite it.
        // Not input: /update-session would otherwise let a client rewrite it.
        client: {
          type: "string",
          required: false,
          input: false,
        },
      },
    },

    user: {
      additionalFields: {
        roleId: { type: "string", required: false, input: false },
        isOwner: { type: "boolean", required: false, defaultValue: false, input: false },
        status: {
          type: "string",
          required: false,
          defaultValue: USER_ACCOUNT_STATUS.ACTIVE,
          input: false,
        },
        twoFactorEnabled: { type: "boolean", required: false, defaultValue: false, input: false },
      },
    },
    plugins: [twoFactor(), activityLog(), noSelfSignUp()],
    databaseHooks: {
      user: {
        update: {
          // Two-factor turned on or off. `twoFactorEnabled` is only ever written
          // by the two-factor plugin's own endpoints, so this is the one place
          // that sees the flag actually flip (see auditTwoFactorToggle).
          after: async (user, ctx) => {
            await auditTwoFactorToggle(
              user as unknown as Parameters<typeof auditTwoFactorToggle>[0],
              ctx,
            );
          },
        },
      },
      session: {
        create: {
          before: async (session, ctx) => {
            const rawUserId =
              "userId" in session && typeof session.userId === "string"
                ? session.userId
                : undefined;

            if (!rawUserId || !isValidId(rawUserId)) {
              throw new APIError("FORBIDDEN", { message: "Authentication failed." });
            }

            const [userDoc] = await getDb()
              .select({ status: users.status })
              .from(users)
              .where(eq(users.id, rawUserId))
              .limit(1);

            if (!userDoc) {
              throw new APIError("FORBIDDEN", { message: "Authentication failed." });
            }

            // A suspended account must not get a session, otherwise the only
            // way to lock someone out is deleting the account.
            const status = userDoc.status || USER_ACCOUNT_STATUS.ACTIVE;
            if (status !== USER_ACCOUNT_STATUS.ACTIVE) {
              throw new APIError("FORBIDDEN", {
                code: "ACCOUNT_SUSPENDED",
                message: "Your account has been suspended. Contact your administrator.",
              });
            }

            // Roles review 12 + 14: an access end date that has passed, or the
            // role's sign-in hours closed (no manager's extension running).
            // Every session is minted here, so the two-factor step is refused too.
            const facts = await loadGateFacts(rawUserId);
            const refusal = facts ? await refusalFor(facts) : null;
            if (refusal) {
              await auditSignInRefused(
                ctx as unknown as Parameters<typeof auditSignInRefused>[0],
                { id: rawUserId, email: facts?.email ?? null, isOwner: false },
                refusal,
              );
              throw signInRefusalError(refusal);
            }

            // Who the session is for. Every session is minted here, re-mints
            // included (two-factor, a password change), so every one carries it.
            const client = resolveSessionClient(
              (ctx?.request?.headers ?? ctx?.headers)?.get("origin"),
            );
            return { data: { ...session, client } };
          },
        },
      },
    },

    trustedOrigins,
  });
}

type AuthInstance = ReturnType<typeof createAuth>;
type GetSessionArgs = Parameters<AuthInstance["api"]["getSession"]>;
type GetSessionReturn = ReturnType<AuthInstance["api"]["getSession"]>;

let authInstance: AuthInstance | null = null;
let authInitPromise: Promise<AuthInstance> | null = null;
let activeSecuritySettings = defaultSecuritySettings;
let authInstanceBuiltAt = 0;

/**
 * `reloadAuthInstance()` only refreshes the process that served the settings
 * save, so on a multi-instance deployment every other process would keep the
 * old session length and password rules until it restarted. Expiring the
 * cached instance bounds that drift to a minute.
 */
const AUTH_INSTANCE_TTL_MS = 60_000;

/** The session with its audience settled: the stored row's when it was read. */
function withSessionClient(session: AuthSession, stored?: unknown): AuthSession {
  return {
    ...session,
    session: {
      ...session.session,
      client: sessionClientOf(stored ?? session.session.client),
    },
  };
}

function idStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.map((entry) => String(entry)) : [];
}

/** G6: `User.branchRoles` as strings; anything malformed is dropped. */
function branchRoleStrings(value: unknown): Array<{ locationId: string; roleId: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const row = entry as { locationId?: unknown; roleId?: unknown } | null;
    return row?.locationId && row.roleId ? [{ locationId: String(row.locationId), roleId: String(row.roleId) }] : [];
  });
}

/**
 * Returns the session with the user's role, status and permissions re-read
 * from the database, or null when the session must not be honored. Null means
 * "treat as signed out".
 *
 * Fails closed: everyone here is privileged, and a five-minute window of
 * stale permissions after an outage is a worse failure than having to sign
 * in again.
 */
async function hydrateSessionUserFromDb(
  session: AuthSession,
): Promise<AuthSession | null> {
  try {
    if (!isValidId(session.user.id)) return null;

    // Also proves the session row still exists, so a revoked session stops
    // here instead of riding the cookie cache — see readLiveSessionUser.
    const userDoc: LiveSessionUser | null = await readLiveSessionUser({
      userId: session.user.id,
      sessionId: session.session.id,
    });

    if (!userDoc) return null;

    const isOwner = userDoc.isOwner === true;
    // No status is an account from before the field (active); a status this
    // version does not know ("inactive", "banned" from a hand edit or old data)
    // is not active: fails closed, as main-app did (RV-REL-E).
    const status: UserAccountStatus = isUserAccountStatus(userDoc.status)
      ? userDoc.status
      : userDoc.status === undefined || userDoc.status === null
        ? USER_ACCOUNT_STATUS.ACTIVE
        : USER_ACCOUNT_STATUS.SUSPENDED;
    const role = userDoc.role ?? null;

    // Roles review 12 + 14: past the access end date, or outside the role's
    // sign-in hours, the session ends here (and is deleted, so it does not
    // come back when the hours open again).
    const refusal = await refusalFor(gateFactsOf(userDoc));
    if (refusal) {
      void endRefusedSession({ id: session.session.id, userId: session.user.id }, refusal);
      return null;
    }
    // Roles review 20: the roles carried beside the main one (gone ones drop out).
    const extraRoles = Array.isArray(userDoc.extraRoles) ? userDoc.extraRoles : [];
    const roleRequiresTwoFactor = !isOwner && anyRoleRequiresTwoFactor([role, ...extraRoles]);

    return withSessionClient(
      {
        ...session,
        user: {
          ...session.user,
          name: typeof userDoc.name === "string" ? userDoc.name : session.user.name,
          email: typeof userDoc.email === "string" ? userDoc.email : session.user.email,
          image: typeof userDoc.image === "string" ? userDoc.image : session.user.image,
          roleId: userDoc.roleId ? String(userDoc.roleId) : null,
          roleName: typeof role?.name === "string" ? role.name : null,
          roleSlug: typeof role?.slug === "string" ? role.slug : null,
          extraRoles: extraRoles.map((extra) => ({
            id: String(extra._id ?? ""),
            name: typeof extra.name === "string" ? extra.name : "",
            slug: typeof extra.slug === "string" ? extra.slug : "",
          })),
          isOwner,
          status,
          twoFactorEnabled: userDoc.twoFactorEnabled === true,
          twoFactorRequired: roleRequiresTwoFactor,
          twoFactorSetupRequired: needsTwoFactorSetup({
            isOwner,
            roleRequiresTwoFactor,
            twoFactorEnabled: userDoc.twoFactorEnabled === true,
          }),
          accessEndsAt: userDoc.accessEndsAt ? new Date(userDoc.accessEndsAt as Date).toISOString() : null,
          locationIds: idStrings(userDoc.locationIds),
          registerIds: idStrings(userDoc.registerIds),
          branchRoles: branchRoleStrings(userDoc.branchRoles),
          homePage: roleHomePageOf(role?.homePage),
          dashboardFocus: roleDashboardFocusOf(role?.dashboardFocus),
          permissions: resolvePermissions({ isOwner, role, extraRoles }),
        },
      },
      userDoc.sessionClient,
    );
  } catch (error) {
    console.error("Failed to hydrate session user from database:", error);
    return null;
  }
}

async function getAuthInstance(): Promise<AuthInstance> {
  if (authInstance && Date.now() - authInstanceBuiltAt < AUTH_INSTANCE_TTL_MS) {
    return authInstance;
  }
  if (authInstance) {
    // Expired: drop it and rebuild from current settings.
    authInstance = null;
    authInitPromise = null;
  }
  if (!authInitPromise) {
    authInitPromise = (async () => {
      // Try to load security settings from database
      let securitySettings: AuthSecuritySettings | undefined;
      try {
        // Read past the request's memo: a security save rebuilds this instance
        // within the same request (`reloadAuthInstance`).
        const settings = await readStoredSettings();
        if (settings?.security) {
          securitySettings = {
            // Clamped, not `|| 7`: that catches 0 but passes -1 straight into
            // the JWT lifetime and expires every session in the store.
            sessionMaxAgeDays: normalizeSessionMaxAgeDays(settings.security.sessionMaxAgeDays),
            passwordPolicy: normalizePasswordPolicy(settings.security),
          };
        }
      } catch (error) {
        console.warn("Could not load security settings from DB, using defaults:", error);
      }

      authInstance = createAuth(securitySettings);
      activeSecuritySettings = securitySettings || defaultSecuritySettings;
      authInstanceBuiltAt = Date.now();
      return authInstance;
    })();
  }
  return authInitPromise;
}

export async function getAuthContext(): Promise<AuthInstance["$context"]> {
  const instance = await getAuthInstance();
  return await instance.$context;
}

// Function to reload auth instance when settings change
export async function reloadAuthInstance(): Promise<void> {
  authInstance = null;
  authInitPromise = null;
  authInstanceBuiltAt = 0;
  await getAuthInstance();
}

/** Password rules currently in force, for the entry points that validate. */
export async function getActivePasswordPolicy(): Promise<PasswordPolicy> {
  await getAuthInstance();
  return activeSecuritySettings.passwordPolicy;
}

/** The signed-in account as every server read sees it. */
export interface AuthUser {
  id: string;
  email: string;
  name: string;
  image?: string | null;
  emailVerified: boolean;
  createdAt: Date;
  updatedAt: Date;
  // Custom fields, re-read from the database on every session read
  roleId: string | null;
  roleName: string | null;
  roleSlug: string | null;
  /**
   * Roles review 20: the roles carried beside the main one. Their keys are in
   * `permissions`; the main role alone decides `homePage` and `dashboardFocus`.
   */
  extraRoles?: Array<{ id: string; name: string; slug: string }>;
  isOwner: boolean;
  status: UserAccountStatus;
  twoFactorEnabled: boolean;
  /** Roles review 13: the role requires two-step verification (never the Owner). */
  twoFactorRequired?: boolean;
  /**
   * Roles review 13: required and not set up yet. Every page sends them to set
   * it up (lib/access/page-guard.ts) and every API refuses them
   * (lib/api/handler.ts) until it is done.
   */
  twoFactorSetupRequired?: boolean;
  /** Roles review 14: when their access ends (ISO); null for no end. */
  accessEndsAt?: string | null;
  locationIds: string[];
  registerIds: string[];
  /** G6: the till role at each branch that has its own (lib/access/branch-roles.ts); applied at the register only. */
  branchRoles?: Array<{ locationId: string; roleId: string }>;
  /** Where the role lands after signing in (lib/access/home-page.ts); the dashboard when absent. */
  homePage?: RoleHomePage;
  /** The job the role's dashboard is laid out for (lib/dashboard/widgets.ts); picked from the keys when "auto" or absent. */
  dashboardFocus?: RoleDashboardFocus;
  /** Resolved for this request (lib/access/permissions.ts): every key for the Owner. */
  permissions: string[];
}

export interface AuthSession {
  user: AuthUser;
  session: {
    id: string;
    userId: string;
    expiresAt: Date;
    /** When this sign-in happened; see lib/auth/recent-sign-in.ts. */
    createdAt?: Date;
    /** Where the session may be used; see lib/auth/session-audience.ts. */
    client: SessionClient;
  };
}

type SessionReadArgs = GetSessionArgs[0] & {
  /**
   * The audiences this read accepts (lib/auth/session-audience.ts). The web
   * unless said otherwise.
   */
  expect?: SessionExpectation;
};

async function readBetterAuthSession(
  args: GetSessionArgs[0],
): Promise<AuthSession | null> {
  const instance = (await getAuthInstance()) as unknown as {
    api: { getSession: (...innerArgs: unknown[]) => GetSessionReturn };
  };
  const session = await instance.api.getSession(args);
  // Cast to our typed session which includes custom fields
  return session as unknown as AuthSession | null;
}

async function readSession({
  expect = "web",
  ...args
}: SessionReadArgs): Promise<AuthSession | null> {
  const typedSession = await readBetterAuthSession(args);
  if (!typedSession) return null;
  const hydratedSession = await hydrateSessionUserFromDb(typedSession);
  if (!hydratedSession) return null;

  // A session from another client is no session here.
  if (!isExpectedClient(hydratedSession.session.client, expect)) return null;

  // A suspended account loses its session whatever it holds, so an
  // administrator can lock someone out without deleting them.
  if (hydratedSession.user.status !== USER_ACCOUNT_STATUS.ACTIVE) return null;

  return hydratedSession;
}

export const auth = {
  async handler(request: Request): Promise<Response> {
    const instance = (await getAuthInstance()) as unknown as {
      handler?: (request: Request) => Promise<Response>;
      (request: Request): Promise<Response>;
    };
    return "handler" in instance
      ? instance.handler!(request)
      : instance(request);
  },
  api: {
    getSession: readSession,
  },
};

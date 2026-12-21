import { auth, getActivePasswordPolicy } from "@/lib/auth/auth";
import { checkPasswordPolicy } from "@/lib/auth/password-policy";
import { passwordContextFor } from "@/lib/auth/password-context";
import { getClientIP } from "@/lib/api/rate-limit-middleware";
import { auditFailedPasswordSignIn } from "@/lib/auth/auth-audit";
import {
  bufferAuthRequest,
  readAuthRequestBody,
  type BufferedAuthRequest,
} from "@/lib/auth/auth-request-body";
import { BodyTooLargeError } from "@/lib/api/read-capped-body";
import {
  clearLoginLockout,
  describeLockout,
  getLoginLockout,
  recordFailedLogin,
  type LockoutState,
} from "@/lib/auth/login-lockout";
import { toNextJsHandler } from "better-auth/next-js";
import { demoAuthRefusal } from "@/lib/auth/demo-auth";
import { getTwoFactorPolicy, isTwoFactorAvailableForUser, mayTurnOffTwoFactor } from "@/lib/auth/two-factor-policy";
import { NextResponse, type NextRequest } from "next/server";

const inner = toNextJsHandler(auth);

const SIGN_IN_PATH = "/api/auth/sign-in/email";

/**
 * Better Auth answers 401 for every credential rejection — unknown address,
 * wrong password, no password account — so this is the one status that means
 * "someone guessed and missed". The 403 raised by our own session hook (a
 * suspended account) is deliberately excluded: that user will retry, and
 * counting them would lock an account whose password they know perfectly well.
 */
const CREDENTIAL_REJECTED = 401;

/** What a failed lockout lookup degrades to: no lock, nothing to warn about. */
const UNLOCKED_FALLBACK: LockoutState = {
  locked: false,
  retryAfterSeconds: 0,
  attemptsRemaining: null,
};

/**
 * `retryAfterSeconds` travels in the body as well as the header so the sign-in
 * form can say how long the wait is in the visitor's own language. `message`
 * stays as the English fallback for anything that is not our UI.
 */
function lockedResponse(state: LockoutState): Response {
  return NextResponse.json(
    {
      code: "ACCOUNT_LOCKED",
      message: describeLockout(state),
      retryAfterSeconds: state.retryAfterSeconds,
    },
    {
      status: 429,
      headers: {
        "Retry-After": String(state.retryAfterSeconds),
        "cache-control": "no-store",
      },
    },
  );
}

/**
 * Re-emit Better Auth's rejection with the number of tries left attached.
 *
 * Being told "wrong password" five times and then finding the account locked
 * reads as a broken login. The count is only added in the final stretch, and
 * the original body and status are otherwise passed through untouched — the
 * form still sees the `code` it branches on.
 */
async function withAttemptsRemaining(
  response: Response,
  attemptsRemaining: number,
): Promise<Response> {
  let body: unknown;
  try {
    body = await response.clone().json();
  } catch {
    return response;
  }
  if (typeof body !== "object" || body === null) return response;

  const headers = new Headers(response.headers);
  // The body is being rebuilt, so anything describing the old bytes has to go —
  // an inherited length is merely wrong, but an inherited encoding would tell
  // the browser to gunzip plain JSON.
  headers.delete("content-length");
  headers.delete("content-encoding");

  return NextResponse.json(
    { ...(body as Record<string, unknown>), attemptsRemaining },
    { status: response.status, headers },
  );
}

/**
 * The address a sign-in is being attempted for, or null when this request is
 * not an email sign-in. JSON or form-encoded, as Better Auth reads it.
 */
async function readSignInEmail(request: NextRequest, body: BufferedAuthRequest): Promise<string | null> {
  if (request.nextUrl.pathname !== SIGN_IN_PATH) return null;

  const email = (await readAuthRequestBody(body.copy()))?.email;
  return typeof email === "string" && email.trim() ? email : null;
}

/**
 * Lockout bookkeeping must never be the reason nobody can log in. Every call
 * runs through here so a database blip degrades to "no lockout this request"
 * instead of a store-wide sign-in outage — and Better Auth shares the same
 * database anyway, so a fault here means authentication was already failing.
 */
async function withoutFailing<T>(
  operation: () => Promise<T>,
  fallback: T,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    console.error("Login lockout check failed:", error);
    return fallback;
  }
}

/**
 * Better Auth endpoints that accept a new password. It enforces the minimum
 * length we hand it, but the uppercase/number/special-character rules from
 * Settings → Security are ours to apply — so they are checked here, before
 * the request reaches it. (`/sign-up/email` is not served; see `noSelfSignUp`.)
 */
const PASSWORD_ENTRY_POINTS: Array<{ path: string; field: string }> = [
  { path: "/api/auth/change-password", field: "newPassword" },
  { path: "/api/auth/reset-password", field: "newPassword" },
];

/**
 * Returns a 400 when the submitted password breaks the configured policy, or
 * null to let the request continue. JSON or form-encoded, as Better Auth
 * reads it; a body it cannot turn into fields it refuses itself.
 */
async function enforcePasswordPolicy(
  request: NextRequest,
  body: BufferedAuthRequest,
): Promise<Response | null> {
  const entry = PASSWORD_ENTRY_POINTS.find(
    ({ path }) => request.nextUrl.pathname === path,
  );
  if (!entry) return null;

  const password = (await readAuthRequestBody(body.copy()))?.[entry.field];
  if (typeof password !== "string") return null;

  const error = checkPasswordPolicy(password, await getActivePasswordPolicy(), await passwordContextFor({ headers: request.headers }));
  if (!error) return null;

  return NextResponse.json(
    { code: "PASSWORD_POLICY", message: error },
    { status: 400 },
  );
}

/**
 * Settings → Security's two-factor switch, held on the server too: with it
 * off, an account that has not enrolled cannot start (the profile hides the
 * card, and the endpoint now refuses it the same). An enrolled account keeps
 * managing what it has (re-enrol, backup codes, turn it off), as the profile
 * shows it.
 */
const TWO_FACTOR_ENROL_PATH = "/api/auth/two-factor/enable";

async function twoFactorEnrolRefusal(request: NextRequest): Promise<Response | null> {
  if (request.nextUrl.pathname !== TWO_FACTOR_ENROL_PATH) return null;
  const session = await auth.api.getSession({ headers: request.headers });
  // Signed out: Better Auth answers it with its own 401.
  if (!session) return null;
  if (isTwoFactorAvailableForUser(session.user, await getTwoFactorPolicy())) return null;
  return NextResponse.json(
    { code: "TWO_FACTOR_OFF", message: "Two-factor sign-in is switched off in Settings → Security." },
    { status: 403 },
  );
}

/**
 * Roles review 13: a role that requires two-step verification keeps it on.
 * Its holders may re-enrol or regenerate backup codes, never turn it off.
 */
const TWO_FACTOR_DISABLE_PATH = "/api/auth/two-factor/disable";

async function twoFactorDisableRefusal(request: NextRequest): Promise<Response | null> {
  if (request.nextUrl.pathname !== TWO_FACTOR_DISABLE_PATH) return null;
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session || mayTurnOffTwoFactor(session.user)) return null;
  return NextResponse.json(
    { code: "TWO_FACTOR_REQUIRED_BY_ROLE", message: "Your role requires two-step verification, so it cannot be turned off." },
    { status: 403 },
  );
}

export async function GET(request: NextRequest): Promise<Response> {
  return inner.GET(request);
}

export async function POST(request: NextRequest): Promise<Response> {
  // Demo: only signing in and out; the shared demo accounts never change.
  const demoRefusal = demoAuthRefusal(request.nextUrl.pathname);
  if (demoRefusal) return demoRefusal;

  // The body read once into memory; every reader, Better Auth included, gets
  // its own copy.
  let body: BufferedAuthRequest;
  try {
    body = await bufferAuthRequest(request);
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return NextResponse.json({ code: "PAYLOAD_TOO_LARGE", message: error.message }, { status: 413 });
    }
    throw error;
  }

  const policyError = await enforcePasswordPolicy(request, body);
  if (policyError) return policyError;

  const twoFactorOff = await twoFactorEnrolRefusal(request);
  if (twoFactorOff) return twoFactorOff;

  const twoFactorKept = await twoFactorDisableRefusal(request);
  if (twoFactorKept) return twoFactorKept;

  // Checked before the request reaches Better Auth so a locked-out attacker
  // stops costing a password hash per guess.
  const signInEmail = await readSignInEmail(request, body);
  const clientIp = signInEmail ? getClientIP(request) : "";

  if (signInEmail) {
    const lockout = await withoutFailing(
      () => getLoginLockout(signInEmail, clientIp),
      UNLOCKED_FALLBACK,
    );
    if (lockout.locked) return lockedResponse(lockout);
  }

  const response = await inner.POST(body.copy());

  if (signInEmail) {
    // A 200 here means the password was right, including when two-factor is on
    // and the response is a `twoFactorRedirect` rather than a session.
    if (response.ok) {
      await withoutFailing(
        () => clearLoginLockout(signInEmail, clientIp),
        undefined,
      );
    } else if (response.status === CREDENTIAL_REJECTED) {
      const lockout = await withoutFailing(
        () => recordFailedLogin(signInEmail, clientIp),
        UNLOCKED_FALLBACK,
      );
      // A wrong password on an account goes in the Activity Log. This is the
      // attempt that tripped a lock, if it did: the ones refused while the
      // lock holds returned above and are not logged.
      await auditFailedPasswordSignIn({
        request,
        email: signInEmail,
        attemptsRemaining: lockout.attemptsRemaining,
        locked: lockout.locked,
        retryAfterSeconds: lockout.retryAfterSeconds,
      });
      // Say so on the attempt that tripped it, rather than letting them find
      // out on the next one.
      if (lockout.locked) return lockedResponse(lockout);
      if (lockout.attemptsRemaining !== null) {
        return withAttemptsRemaining(response, lockout.attemptsRemaining);
      }
    }
  }

  return response;
}

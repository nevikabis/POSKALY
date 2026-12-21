import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { auth, type AuthSession } from "@/lib/auth/auth";
import { hasPermission, type PermissionRequirement } from "@/lib/access/permissions";
import {
  rateLimitByIP,
  rateLimitByUser,
  type RateLimitPreset,
} from "@/lib/api/rate-limit-middleware";
import {
  handleApiError,
  ApiError,
  AuthenticationError,
  AuthorizationError,
} from "@/lib/api/errors";
import { getDemoModeMutationResponse } from "@/lib/demo-mode";
import { runIdempotent, type IdempotencyOptions } from "@/lib/api/idempotency";
import { withRequestScope } from "@/lib/api/request-scope";

/**
 * Route-handler wrapper that owns the boilerplate every API route repeats:
 * session loading, permission gating, demo policy, rate
 * limiting, idempotent replay, awaiting dynamic route params, and the
 * try/catch that funnels errors through `handleApiError`.
 *
 * ```ts
 * export const GET = withApi(
 *   { auth: "user", permission: "sales.view" },
 *   async ({ request, session }) => successResponse(data),
 * );
 *
 * export const POST = withApi<{ id: string }>(
 *   {
 *     auth: "user",
 *     permission: "sales.create",
 *     rateLimit: { action: "sales:create", preset: "moderate" },
 *     idempotency: { routeId: "sales.create" },
 *   },
 *   async ({ request, params, session }) => {
 *     // session is non-null here; params.id is typed
 *     return successResponse(await create(params.id));
 *   },
 * );
 * ```
 *
 * Auth modes:
 * - undefined  — public route; the session is not loaded.
 * - "optional" — session is loaded but may be null.
 * - "user"     — a signed-in web session is required. With `permission`,
 *                the session's resolved permissions (lib/access/permissions.ts)
 *                must hold it — the Owner holds every key — or the route
 *                answers 403 before the handler runs.
 *
 * Demo modes (`demo`, only meaningful while DEMO_MODE is on):
 * - undefined         — refuse DELETE, allow creates and updates (default).
 * - "block-mutations" — refuse every write.
 * - "allow"           — never refuse.
 */

export type ApiSession = AuthSession;

interface ApiContext<TParams> {
  request: NextRequest;
  /** Awaited dynamic route params (empty object for static routes). */
  params: TParams;
  session: ApiSession | null;
  /** The caller's resolved permissions: empty for an anonymous caller. */
  permissions: readonly string[];
}

interface AuthedApiContext<TParams> extends ApiContext<TParams> {
  session: ApiSession;
}

interface WithApiOptions {
  auth?: "optional" | "user";
  /**
   * The permission key(s) the caller must hold (auth: "user"). An array
   * requires any of them by default; `permissionMode: "all"` requires all.
   */
  permission?: PermissionRequirement;
  permissionMode?: "any" | "all";
  /**
   * Per-user rate limit (per-IP when the route is public / the caller is
   * anonymous). `action` names the bucket, e.g. "sales:create".
   */
  rateLimit?: { action: string; preset?: RateLimitPreset };
  /**
   * How this route behaves on a demo deployment. A demo has to stay
   * explorable, so only destructive calls are refused by default. Two escapes:
   * - "block-mutations": refuse every write (settings, profile, anything that
   *   reaches a real external service such as sending email).
   * - "allow": never refuse, including DELETE.
   */
  demo?: "block-mutations" | "allow";
  /** Wording for the refusal, when the generic notice would misdescribe the surface. */
  demoMessage?: string;
  /**
   * Replay protection for a write the client may retry (lib/api/idempotency.ts):
   * with an `Idempotency-Key` header, the first request runs and a retry gets
   * the first answer. Keys are scoped to the signed-in user, so this requires
   * `auth: "user"`.
   */
  idempotency?: IdempotencyOptions;
  /**
   * One read of the settings and the tax tables for the whole request
   * (lib/api/request-scope.ts). On by default for GET; a write opts in when
   * it never writes settings, tax or categories before reading them again
   * (the till's sale, return, balance and drawer routes). Without it, the till's
   * sale read the settings six times (Q1, query logging on the perf rig).
   */
  requestScope?: boolean;
}

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function isDemoRefused(policy: WithApiOptions["demo"], method: string) {
  if (policy === "allow") return false;
  if (policy === "block-mutations") return WRITE_METHODS.has(method);
  return method === "DELETE";
}

type RouteHandler<TParams> = (
  request: NextRequest,
  context: { params: Promise<TParams> },
) => Promise<NextResponse | Response>;

export function withApi<TParams = Record<string, never>>(
  options: WithApiOptions & { auth: "user" },
  handler: (ctx: AuthedApiContext<TParams>) => Promise<NextResponse | Response>,
): RouteHandler<TParams>;
export function withApi<TParams = Record<string, never>>(
  options: WithApiOptions & { auth?: "optional" },
  handler: (ctx: ApiContext<TParams>) => Promise<NextResponse | Response>,
): RouteHandler<TParams>;
export function withApi<TParams = Record<string, never>>(
  options: WithApiOptions,
  handler: (ctx: AuthedApiContext<TParams>) => Promise<NextResponse | Response>,
): RouteHandler<TParams> {
  if (options.permission && options.auth !== "user") {
    throw new Error('withApi: `permission` requires `auth: "user"`.');
  }
  if (options.idempotency && options.auth !== "user") {
    throw new Error('withApi: `idempotency` requires `auth: "user"`.');
  }

  return async (request, context) => {
    try {
      let session: ApiSession | null = null;

      if (options.auth) {
        session = await auth.api.getSession({ headers: await headers() });
        // Roles review 13: two-step verification the role requires comes
        // first; the setup page uses Better Auth's own endpoints, not these.
        // A route open to anyone answers them as it answers a visitor.
        if (session?.user.twoFactorSetupRequired) {
          if (options.auth === "optional") session = null;
          else throw new ApiError(
            "Your role requires two-step verification. Set it up to continue.",
            403,
            "TWO_FACTOR_SETUP_REQUIRED",
          );
        }
        if (options.auth !== "optional") {
          if (!session) throw new AuthenticationError();
          if (
            options.permission &&
            !hasPermission(session.user.permissions, options.permission, options.permissionMode)
          ) {
            throw new AuthorizationError();
          }
        }
      }

      // The restaurant's API is a restaurant-type shop's alone (restaurant, cafe, quick service, catering): any other type
      // gets a 403, whatever its Settings → Restaurant switch says (owner, 2026-12-07). Loaded on use: no import cycle.
      if (request.nextUrl.pathname.startsWith("/api/restaurant/")) {
        const { featureUnavailableMessage, hasFeature } = await import("@/lib/business-type");
        if (!(await hasFeature("restaurant"))) throw new AuthorizationError(featureUnavailableMessage("restaurant"));
      }

      // After auth so anonymous callers still get a 401 rather than a demo
      // notice, and before rate limiting so a refused call costs no quota.
      const demoBlock = getDemoModeMutationResponse({
        when: isDemoRefused(options.demo, request.method),
        ...(options.demoMessage ? { message: options.demoMessage } : {}),
      });
      if (demoBlock) return demoBlock;

      if (options.rateLimit) {
        const preset = options.rateLimit.preset ?? "lenient";
        if (session) {
          await rateLimitByUser(request, session.user.id, options.rateLimit.action, preset);
        } else {
          await rateLimitByIP(request, preset);
        }
      }

      const params = context?.params ? await context.params : ({} as TParams);

      // The overloads guarantee handlers only see a non-null session when
      // they declared auth: "user"; the cast reflects that. The idempotency
      // step hands its own copy of the request (it read the body to hash it).
      const run = (body: NextRequest = request) =>
        handler({
          request: body,
          params,
          session: session as ApiSession,
          permissions: session?.user.permissions ?? [],
        });

      const scoped = options.requestScope ?? (request.method === "GET" || request.method === "HEAD");
      const answer = options.idempotency && session ? () => runIdempotent(request, session.user.id, options.idempotency!, run, params as Record<string, unknown>) : () => run();
      return await (scoped ? withRequestScope(answer) : answer());
    } catch (error) {
      return handleApiError(error);
    }
  };
}

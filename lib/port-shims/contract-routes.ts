import type { NextRequest } from "next/server";
import type * as z from "zod";
import { withApi, type ApiSession } from "@/lib/api/handler";
import { AuthenticationError, AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { hasPermission } from "@/lib/access/permissions";
import { createAuditContext, type AuditContext } from "@/lib/audit";
import { featureRefusal, tenantHasFeature } from "./entitlements";
import { featureUnavailableMessage, hasFeature, sharedFeatureSwitch } from "@/lib/business-type";
import type { RouteSpec } from "./contracts";

/**
 * BT port wave 5: serves posmic's API modules (`apps/api/src/modules/<area>/routes.ts`, Fastify) from one Next.js
 * catch-all route per area. A module is copied as written: `defineModule`, `registerContractRoute`, `respond`, `wire`,
 * `memberSession` and `auditContextOf` are this file's. The contract's path `/api/v1/x` is served at `/api/x`.
 *
 * Per request: the contract is found by method and path; the session is read (required unless the contract is
 * `anonymous`); the contract's permission (any of a list) and feature (`tenantHasFeature`, so the business type) are
 * checked; params, query and body are parsed with the contract's schemas (a failure is a 400 with the fields). The answer
 * is Posify's `{ success, data }` envelope, never cached; errors are `withApi`'s.
 */

export interface PortRequest {
  next: NextRequest;
  session: ApiSession | null;
  headers: Headers;
}

type Out<T> = T extends z.ZodType ? z.output<T> : Record<string, string | undefined>;

export interface PortReply<T = unknown> {
  __portReply: true;
  data: T;
  status?: number;
  headers?: Record<string, string>;
}

export type ContractHandler<S extends RouteSpec> = (ctx: {
  request: PortRequest;
  params: Out<S["params"]>;
  query: Out<S["querystring"]>;
  body: Out<S["body"]>;
}) => Promise<PortReply | unknown>;

interface Registered {
  contract: RouteSpec;
  pattern: RegExp;
  names: string[];
  handler: ContractHandler<RouteSpec>;
}

export interface PortApp {
  routes: Registered[];
}

export interface PortModule {
  name: string;
  contracts?: unknown;
  register(app: PortApp): void;
}

export function defineModule(module: PortModule): PortModule {
  return module;
}

export function registerContractRoute<S extends RouteSpec>(app: PortApp, contract: S, handler: ContractHandler<S>): void {
  const path = contract.path.replace(/^\/api\/v1\//, "/api/");
  const names: string[] = [];
  const source = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/:(\w+)/g, (_, name: string) => {
    names.push(name);
    return "([^/]+)";
  });
  app.routes.push({ contract, pattern: new RegExp(`^${source}$`), names, handler: handler as unknown as ContractHandler<RouteSpec> });
}

export function respond<T>(data: T, options: { status?: number; headers?: Record<string, string> } = {}): PortReply<T> {
  return { __portReply: true, data, ...options };
}

/** posmic's wire format: dates as ISO strings (JSON does it), decimals as they are. */
export function wire<T>(value: T): T {
  return value;
}

export const API_CACHE_CONTROL = "no-store";

export interface PortSessionUser {
  id: string;
  name: string | null;
  email: string | null;
  permissions: string[];
  isOwner: boolean;
  roleSlug: string | null;
  locationIds: string[];
  registerIds: string[];
}

/** The signed-in staff member, as posmic's `memberSession` gives it. */
export async function memberSession(request: PortRequest): Promise<{ user: PortSessionUser }> {
  const session = request.session;
  if (!session) throw new AuthenticationError();
  const user = session.user as unknown as Record<string, unknown>;
  return {
    user: {
      id: String(user.id),
      name: typeof user.name === "string" ? user.name : null,
      email: typeof user.email === "string" ? user.email : null,
      permissions: [...((user.permissions as string[] | undefined) ?? [])],
      isOwner: user.isOwner === true,
      roleSlug: typeof user.roleSlug === "string" ? user.roleSlug : null,
      locationIds: ((user.locationIds as string[] | null | undefined) ?? []).map(String),
      registerIds: ((user.registerIds as string[] | null | undefined) ?? []).map(String),
    },
  };
}

export function auditContextOf(request: PortRequest, user: { id: string; email?: string | null; isOwner?: boolean | null; roleSlug?: string | null }): AuditContext {
  return createAuditContext(request.next, { user: { id: user.id, email: user.email ?? undefined, isOwner: user.isOwner ?? null, roleSlug: user.roleSlug ?? null } });
}

function parse<T>(schema: z.ZodType | undefined, value: unknown, fallback: T): unknown {
  if (!schema) return fallback;
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const errors: Record<string, string[]> = {};
  for (const issue of result.error.issues) {
    const key = issue.path.length > 0 ? issue.path.join(".") : "_";
    (errors[key] ??= []).push(issue.message);
  }
  throw new ValidationError(errors);
}

function queryOf(request: NextRequest): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of request.nextUrl.searchParams) out[key] = value;
  return out;
}

/**
 * POS-155 (posmic c92591660, 5a0d653e5): the keys a route's permission is checked against. A contract open to the till
 * (`auth` names `operator`, e.g. the hotel's front desk) is the person working the till: with a colleague switched in by PIN,
 * their own keys, as the handler acts as them (`tillActor`); one who no longer works the till (no `pos.access`) is refused
 * rather than passed by the signed-in account's keys. Every other contract, or no one switched in: the signed-in account's.
 */
async function gateKeysOf(contract: Registered["contract"], request: NextRequest, session: ApiSession): Promise<readonly string[]> {
  const sessionKeys = session.user.permissions;
  if (!Array.isArray(contract.auth) || !contract.auth.includes("operator")) return sessionKeys;
  const { resolvePosOperator } = await import("@/lib/pos/operator");
  const operator = await resolvePosOperator(session.user as unknown as Parameters<typeof resolvePosOperator>[0], request.cookies);
  if (!operator.switched) return sessionKeys;
  if (!operator.isOwner && !hasPermission(operator.permissions, "pos.access")) {
    throw new AuthorizationError(`${operator.name} no longer works the till: enter another PIN`);
  }
  return operator.permissions;
}

/** The Next.js handlers (GET, POST, PUT, PATCH, DELETE) for one or more ported modules. */
/**
 * BT port wave 4: `options.feature` gates the whole area by business type or shared switch (`hasFeature`): any one of
 * the keys open serves it, otherwise every route answers 403.
 */
export function portRoutes(modules: readonly PortModule[], options: { feature?: string | readonly string[] } = {}) {
  const app: PortApp = { routes: [] };
  for (const portModule of modules) portModule.register(app);

  // Typed for any route params (a catch-all `path`, an `[id]`): the router reads the URL, not the params.
  const handle = withApi<Record<string, string | string[] | undefined>>({ auth: "optional" }, async ({ request, session }) => {
    const path = request.nextUrl.pathname.replace(/\/+$/, "");
    const method = request.method.toUpperCase();
    let match: { route: Registered; values: string[] } | null = null;
    for (const route of app.routes) {
      if (route.contract.method !== method) continue;
      const found = route.pattern.exec(path);
      if (found) {
        match = { route, values: found.slice(1) };
        break;
      }
    }
    if (!match) throw new NotFoundError("Route");
    const { contract, names, handler } = match.route;

    // Who may call it is decided before the business type is read (a settings row) or the body is.
    const anonymous = Array.isArray(contract.auth) && contract.auth.includes("anonymous");
    if (!anonymous) {
      if (!session) throw new AuthenticationError();
      const permission = contract.permission;
      if (permission !== undefined) {
        const keys = (typeof permission === "string" ? [permission] : [...permission]) as string[];
        if (!hasPermission(await gateKeysOf(contract, request, session), keys)) throw new AuthorizationError();
      }
    }
    if (options.feature !== undefined) {
      const keys = typeof options.feature === "string" ? [options.feature] : options.feature;
      const open = await Promise.all(keys.map((key) => hasFeature(key)));
      if (!open.some(Boolean)) throw new AuthorizationError(featureUnavailableMessage(keys.find(sharedFeatureSwitch) ?? keys[0] ?? ""));
    }
    if (typeof contract.feature === "string" && !(await tenantHasFeature(contract.feature))) {
      throw featureRefusal(contract.feature);
    }

    const rawParams = Object.fromEntries(names.map((name, index) => [name, decodeURIComponent(match!.values[index] ?? "")]));
    const params = parse(contract.params, rawParams, rawParams);
    const query = parse(contract.querystring, queryOf(request), queryOf(request));
    let body: unknown = {};
    if (method !== "GET" && method !== "DELETE") {
      const text = await request.text();
      let json: unknown = {};
      if (text) {
        try {
          json = JSON.parse(text) as unknown;
        } catch {
          throw new ValidationError("The body is not valid JSON");
        }
      }
      body = parse(contract.body, json, json);
    }

    const answer = await handler({ request: { next: request, session, headers: request.headers }, params, query, body } as never);
    // Hotel port T4 (D-871): a route that hands over a file's bytes answers a Response of its own.
    if (answer instanceof Response) return answer;
    const reply = answer && typeof answer === "object" && (answer as PortReply).__portReply ? (answer as PortReply) : { data: answer, status: 200 };
    return successResponse(reply.data, undefined, reply.status ?? 200);
  });

  return { GET: handle, POST: handle, PUT: handle, PATCH: handle, DELETE: handle };
}

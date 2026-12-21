import "server-only";

import { NextResponse, type NextRequest } from "next/server";
import type * as z from "zod";
import { withApi, type ApiSession } from "@/lib/api/handler";
import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { resolveClientIp } from "@/lib/api/client-ip";
import { getDemoModeMutationResponse } from "@/lib/demo-mode";
import { hasPermission } from "@/lib/access/permissions";
import { assertRestaurant } from "@/lib/restaurant/port-deps";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";

/**
 * BT port wave 8: posmic's contract routes (packages/contracts, apps/api's Fastify modules) run on Posify's `withApi`.
 * A module registers its handlers against posmic's contracts as it did (`registerContractRoute`); the catch-all routes
 * under app/api/v1/<area>/[...path] hand each request to `dispatchContract`, which finds the contract by method and
 * path, checks the session's keys (any of the contract's `permission`), the restaurant type (`module: "restaurant"`:
 * 403 for any other business type), parses the params, query and body with the contract's schemas, and answers the
 * handler's data through the contract's response schema in Posify's envelope (`{ success, data }`).
 */

/** What a ported handler reads as posmic's Fastify request. */
export interface PortRequest {
  next: NextRequest;
  session: ApiSession;
  permissions: readonly string[];
  scope: { ip: string | null; tenant?: { handle: string } };
  headers: Record<string, string | undefined>;
  /** BT port wave 3: "https" or "http", for a cookie's Secure flag. */
  protocol?: string;
}

/** BT port wave 3: what a ported handler reads as posmic's Fastify reply: headers it sets go on the answer (a session cookie). */
export interface PortReply {
  header(name: string, value: string): PortReply;
}

type AnyContract = {
  id: string;
  method: string;
  path: string;
  status?: number | readonly number[];
  permission?: string | readonly string[];
  permissionMode?: "any" | "all";
  module?: string;
  params?: z.ZodType;
  querystring?: z.ZodType;
  body?: z.ZodType;
  response?: z.ZodType;
};

type HandlerArgs = { request: PortRequest; reply: PortReply; params: any; query: any; body: any };
type Handler = (args: HandlerArgs) => Promise<unknown> | unknown;

interface Entry {
  contract: AnyContract;
  pattern: RegExp;
  keys: string[];
  handler: Handler;
}

const RESPONDED = Symbol("responded");
interface Responded {
  [RESPONDED]: true;
  data: unknown;
  status?: number;
  headers?: Record<string, string>;
}

export function respond(data: unknown, options: { status?: number; headers?: Record<string, string>; replayed?: boolean } = {}): any {
  // posmic: a replay answers 200, a first write the contract's status (201 for a create).
  return { [RESPONDED]: true, data, status: options.status ?? (options.replayed === true ? 200 : undefined), headers: options.headers } satisfies Responded;
}

const REGISTRY_KEY = "__posifyPortContractRoutes";
function registry(): Entry[] {
  const holder = globalThis as unknown as Record<string, Entry[] | undefined>;
  return (holder[REGISTRY_KEY] ??= []);
}

function compile(path: string): { pattern: RegExp; keys: string[] } {
  const keys: string[] = [];
  const source = path
    .split("/")
    .map((part) => {
      if (part.startsWith(":")) {
        keys.push(part.slice(1));
        return "([^/]+)";
      }
      return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("/");
  return { pattern: new RegExp(`^${source}$`), keys };
}

export function registerContractRoute(_app: unknown, contract: any, handler: (args: any) => any): void {
  const entries = registry();
  const id = (contract as AnyContract).id;
  const at = entries.findIndex((entry) => entry.contract.id === id);
  const { pattern, keys } = compile((contract as AnyContract).path);
  const entry: Entry = { contract, pattern, keys, handler };
  if (at >= 0) entries[at] = entry;
  else entries.push(entry);
}

const FEATURES_KEY = "__posifyPortContractFeatures";
function featureMap(): Record<string, string> {
  const holder = globalThis as unknown as Record<string, Record<string, string> | undefined>;
  return (holder[FEATURES_KEY] ??= {});
}

/**
 * BT port wave 2: posmic's CONTRACT_FEATURES (packages/contracts/src/features.ts) for the modules a wave registers: a
 * contract id prefix (ending in ".") or an exact id, and the feature it sits behind (`tenantHasFeature`: 403 when off).
 */
export function registerContractFeatures(map: Readonly<Record<string, string>>): void {
  Object.assign(featureMap(), map);
}

function featureOfContract(contract: { id: string; feature?: string }): string | null {
  if (contract.feature) return contract.feature;
  const map = featureMap();
  let best: string | null = null;
  for (const prefix of Object.keys(map)) {
    const matches = prefix.endsWith(".") ? contract.id.startsWith(prefix) : contract.id === prefix;
    if (matches && (best === null || prefix.length > best.length)) best = prefix;
  }
  return best === null ? null : (map[best] ?? null);
}

/** posmic's `defineModule`: runs the module's `register` once. */
export function defineModule(module: { name: string; contracts?: unknown; register: (app: unknown) => void }) {
  module.register(null);
  return module;
}

function issuesOf(error: z.ZodError, at: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = [at, ...issue.path.map(String)].filter(Boolean).join(".") || at;
    (out[key] ??= []).push(issue.message);
  }
  return out;
}

function parseWith(schema: z.ZodType | undefined, value: unknown, at: string): unknown {
  if (!schema) return value;
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ValidationError(issuesOf(parsed.error, at));
  return parsed.data;
}

function queryOf(url: URL): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const key of new Set(url.searchParams.keys())) {
    const all = url.searchParams.getAll(key);
    out[key] = all.length > 1 ? all : all[0]!;
  }
  return out;
}

/**
 * The demo deployment's write policy (tests/demo-mode-routes.json) for one contract a catch-all serves: its gate refuses
 * every DELETE, and these writes are refused here once the contract is known, as their own routes would be. A settings
 * save (every key it asks for is `settings.*`), and the writes that reach outside the demo, reveal a secret or import
 * in bulk.
 */
const DEMO_REFUSED_CONTRACTS: Readonly<Record<string, "outward" | "import">> = {
  "digital.products.rollSecret": "outward",
  "digital.products.test": "outward",
  "digital.fulfilments.resend": "outward",
  "b2b.portalUsers.invite": "outward",
  "b2b.portalUsers.resend": "outward",
  "b2bPortal.signIn.code": "outward",
  "b2bPortal.statement.pay": "outward",
  "digital.pools.import": "import",
  "autoParts.numbers.import": "import",
};

/** Every contract the catch-alls loaded so far serve (tests/demo-mode-routes.test.ts reads their demo policy). */
export function servedContracts(): readonly Pick<AnyContract, "id" | "method" | "path" | "permission">[] {
  return registry().map((entry) => entry.contract);
}

export function contractDemoRefusal(contract: Pick<AnyContract, "id" | "method" | "permission">): "settings" | "outward" | "import" | null {
  if (contract.method === "GET") return null;
  const keys = contract.permission === undefined ? [] : typeof contract.permission === "string" ? [contract.permission] : [...contract.permission];
  if (keys.length > 0 && keys.every((key) => key.startsWith("settings."))) return "settings";
  return DEMO_REFUSED_CONTRACTS[contract.id] ?? null;
}

async function run(request: NextRequest, session: ApiSession, permissions: readonly string[], allow?: (contractId: string) => boolean): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const match = registry()
    .map((entry) => ({ entry, found: entry.contract.method === method ? entry.pattern.exec(url.pathname) : null }))
    .find((candidate) => candidate.found);
  if (!match) return NextResponse.json({ success: false, message: "Not found", code: "NOT_FOUND" }, { status: 404 });
  const { entry, found } = match;
  const { contract } = entry;
  if (allow && !allow(contract.id)) return NextResponse.json({ success: false, message: "Not found", code: "NOT_FOUND" }, { status: 404 });
  if (contract.module === "restaurant") await assertRestaurant();
  const feature = featureOfContract(contract as { id: string; feature?: string });
  if (feature && !(await tenantHasFeature(feature))) throw new AuthorizationError("This feature is not available for this type of business.");
  if (contract.permission) {
    const wanted = typeof contract.permission === "string" ? [contract.permission] : [...contract.permission];
    const user = { isOwner: Boolean((session.user as { isOwner?: boolean }).isOwner), permissions: [...permissions] };
    const ok =
      user.isOwner ||
      (contract.permissionMode === "all" ? wanted.every((key) => hasPermission(user.permissions, key)) : wanted.some((key) => hasPermission(user.permissions, key)));
    if (!ok) throw new AuthorizationError();
  }
  const demoBlock = getDemoModeMutationResponse({ when: contractDemoRefusal(contract) !== null });
  if (demoBlock) return demoBlock;
  const rawParams = Object.fromEntries(entry.keys.map((key, index) => [key, decodeURIComponent(found![index + 1]!)]));
  const params = parseWith(contract.params, rawParams, "params");
  const query = parseWith(contract.querystring, queryOf(url), "query");
  let body: unknown = undefined;
  if (contract.body) {
    const text = await request.text();
    let json: unknown = {};
    if (text.trim()) {
      try {
        json = JSON.parse(text);
      } catch {
        throw new ValidationError("The body is not valid JSON");
      }
    }
    body = parseWith(contract.body, json, "body");
  }
  const headers: Record<string, string | undefined> = {};
  request.headers.forEach((value, key) => {
    headers[key] = value;
  });
  const portRequest: PortRequest = {
    next: request,
    session,
    permissions,
    scope: { ip: resolveClientIp(request.headers), tenant: { handle: "" } },
    headers,
    protocol: url.protocol.replace(":", ""),
  };
  const replyHeaders = new Headers();
  const reply: PortReply = {
    header(name, value) {
      replyHeaders.append(name, value);
      return reply;
    },
  };
  const result = await entry.handler({ request: portRequest, reply, params, query, body });
  const responded = result && typeof result === "object" && RESPONDED in (result as object) ? (result as Responded) : null;
  const data = responded ? responded.data : result;
  const defaultStatus = Array.isArray(contract.status) ? contract.status[0] : (contract.status ?? 200);
  const status = responded?.status ?? (defaultStatus as number);
  let wire = data;
  if (contract.response && data !== undefined) {
    const out = contract.response.safeParse(data);
    if (out.success) wire = out.data;
    else console.warn(`[restaurant api] ${contract.id}: the answer does not match its contract`, out.error.issues.slice(0, 3));
  }
  const answer = NextResponse.json({ success: true, data: wire ?? null }, { status, headers: responded?.headers });
  replyHeaders.forEach((value, key) => answer.headers.append(key, value));
  return answer;
}

type CatchAllParams = Record<string, string | string[] | undefined>;
type CatchAllHandler = (request: NextRequest, context: { params: Promise<CatchAllParams> }) => Promise<Response>;

/**
 * Every key the contracts served under `base` (their path, `:id` and all) ask for; any one of them opens the area's
 * gate. Null when one of them asks for none: then the gate cannot narrow and each contract's own check decides.
 */
function areaPermissions(base: string): string[] | null {
  const served = registry().filter((entry) => entry.contract.path === base || entry.contract.path.startsWith(`${base}/`));
  if (served.length === 0) throw new Error(`contractRouteHandler: no contract is served under ${base}`);
  const keys = new Set<string>();
  for (const { contract } of served) {
    if (!contract.permission) return null;
    for (const key of typeof contract.permission === "string" ? [contract.permission] : contract.permission) keys.add(key);
  }
  return [...keys].sort();
}

/**
 * The handler of a catch-all route under app/api/v1/<area>/[...path], `base` its path as the contracts write it
 * (`/api/v1/customers/:id/contracts`). The gate asks for one of the area's keys, so an account that holds none is
 * refused (403) before any contract is matched or the business type read; the contract's own keys are checked after.
 * Typed for any route params (a catch-all `path`, an `[id]`), so Next accepts it on every route that mounts it; the
 * router reads the URL, not the params.
 */
export function contractRouteHandler(load: () => Promise<unknown>, base: string) {
  let gate: Promise<CatchAllHandler> | null = null;
  const gated = async (): Promise<CatchAllHandler> => {
    await load();
    const permission = areaPermissions(base);
    return withApi<CatchAllParams>(
      { auth: "user", ...(permission ? { permission } : {}), rateLimit: { action: "restaurant:api", preset: "browse" } },
      async ({ request, session, permissions }) => run(request, session, permissions),
    );
  };
  const handler: CatchAllHandler = async (request, context) => {
    gate ??= gated().catch((error: unknown) => {
      gate = null;
      throw error;
    });
    return (await gate)(request, context);
  };
  return handler;
}

/**
 * BT port wave 3: the handler of a public catch-all (the B2B portal, the digital download link). No sign-in is needed;
 * only the contracts `allow` names are served (any other answers 404), and those carry no permission. A handler that
 * reads a member's session must not be allowed here.
 */
export function publicContractRouteHandler(load: () => Promise<unknown>, allow: (contractId: string) => boolean) {
  return withApi<Record<string, string | string[] | undefined>>({ auth: "optional", rateLimit: { action: "port:public", preset: "browse" } }, async ({ request, session }) => {
    await load();
    return run(request, (session ?? { user: {} }) as ApiSession, [], allow);
  });
}

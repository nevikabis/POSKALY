import * as z from "zod";

/**
 * Route contracts: one object per native endpoint recording everything the
 * API's pipeline, the OpenAPI document and the clients need. The vocabulary is
 * Posify's `withApi` options (lib/api/handler.ts) widened to the hosted
 * platform's principals (blueprint §3.3 and §13).
 */

export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

const WRITE_METHODS: ReadonlySet<HttpMethod> = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Every principal kind of the one Principal union (blueprint §13 seam 1). */
export const AUTH_KINDS = [
  "member",
  "operator",
  "device",
  "platform_admin",
  "anonymous",
  "customer",
  "api_key",
  "webhook",
  "system",
] as const;
export type AuthKind = (typeof AUTH_KINDS)[number];

/** Kinds reserved for later phases: in the union now, refused by `defineRoute` until a phase implements them. */
// `webhook` is live since S5.2 (billing returns and IPNs, D-15); `customer` since P07 (a customer's portal,
// feedback or unsubscribe link, S0-REDS D-383).
// CG3 (W2-T5, D-521): `api_key` is live: a native route opts in to keys by listing it in `auth`.
export const RESERVED_AUTH_KINDS = ["system"] as const satisfies readonly AuthKind[];
export type ReservedAuthKind = (typeof RESERVED_AUTH_KINDS)[number];
export type ActiveAuthKind = Exclude<AuthKind, ReservedAuthKind>;

export type PermissionMode = "any" | "all";
export type Idempotency = "required" | "optional";
export type Exposure = "internal" | "public";
export type SuccessStatus = 200 | 201 | 202;
/**
 * R-14 (D-101): a create that may be a replay. The first create answers 201;
 * a replay of the same key (the body's own key, or the Idempotency-Key store)
 * answers 200 with the first answer.
 */
export const CREATED_OR_REPLAYED = [201, 200] as const;
export type CreatedOrReplayed = typeof CREATED_OR_REPLAYED;
export type ContractStatus = SuccessStatus | CreatedOrReplayed;

/**
 * R-11 (D-103): a route on its way out. The answers carry `Deprecation`
 * (RFC 9745, the `since` date), `Sunset` (RFC 8594) when a removal date is
 * set, and `Link: <successor>; rel="successor-version"`.
 */
export interface Deprecation {
  /** When it was deprecated: `YYYY-MM-DD` (UTC). */
  since: string;
  /** When it may stop answering: `YYYY-MM-DD` (UTC). */
  sunset?: string;
  /** What to call instead: a path under an API prefix. */
  successor?: string;
}

/** Posify's rate-limit presets (lib/rate-limit.ts `rateLimitPresets`). */
export const RATE_LIMIT_PRESETS = ["strict", "moderate", "lenient", "browse", "veryStrict"] as const;
export type RateLimitPreset = (typeof RATE_LIMIT_PRESETS)[number];

export interface RateLimit {
  /** The bucket, e.g. "sales:create". */
  action: string;
  /** Defaults to "lenient", as withApi does. */
  preset?: RateLimitPreset;
}

/** Posify's Idempotency-Key format (lib/api/idempotency.ts KEY_PATTERN). */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,200}$/;
export const IDEMPOTENCY_KEY_HEADER = "idempotency-key";
export const TENANT_HANDLE_HEADER = "x-tenant-handle";
export const CLIENT_HEADER = "x-client";

/** A header a route reads, as the document shows it (R-26). */
export interface HeaderDoc {
  name: string;
  required: boolean;
  description: string;
}

/**
 * R-11 (D-103): the API's version prefixes. `/api/v1` is today's; a breaking
 * change ships as a new route under the next prefix while the old one
 * answers with `deprecated` set. The copied Posify routes stay under v1.
 */
export const API_PREFIXES = ["/api/v1", "/api/v2"] as const;
export type ApiPrefix = (typeof API_PREFIXES)[number];
/** The current prefix. */
export const API_PREFIX = "/api/v1" satisfies ApiPrefix;

/** R-16 (D-102): the largest body a route takes unless its contract says otherwise (Fastify's own default, now stated). */
export const DEFAULT_BODY_LIMIT = 1024 * 1024;
/** No contract may take more than this. */
export const MAX_BODY_LIMIT = 16 * 1024 * 1024;

/** A module key (blueprint §3.5): the verticals and later modules; core routes name none. */
const MODULE_PATTERN = /^[a-z][a-z0-9_]{1,31}$/;

/** `:name` segments of a Fastify path. */
export type PathParamNames<P extends string> = P extends `${string}:${infer Name}/${infer Rest}`
  ? Name | PathParamNames<`/${Rest}`>
  : P extends `${string}:${infer Name}`
    ? Name
    : never;

type ObjectSchema = z.ZodObject;

export interface RouteSpec {
  /** Stable operation id, dotted lower camel: "health.get", "pos.sales.create". */
  id: string;
  method: HttpMethod;
  /** Fastify syntax under an API prefix: "/api/v1/pos/sales/:id". */
  path: ApiPrefix | `${ApiPrefix}/${string}`;
  /** Principal kinds allowed; "anonymous" beside others means the principal is optional. */
  auth: readonly [AuthKind, ...AuthKind[]];
  /** Permission key(s); an array needs any of them unless `permissionMode: "all"`. */
  permission?: string | readonly [string, ...string[]];
  permissionMode?: PermissionMode;
  /** Module key that must be enabled for the tenant (403 MODULE_DISABLED); a core route names none (R-21). */
  module?: string;
  /**
   * PB-01 (D-376): the plan feature below the module the route belongs to (403 MODULE_DISABLED with
   * `details.feature`). Most routes take theirs from `CONTRACT_FEATURES` (./features.ts) by id; one names
   * its own here.
   */
  feature?: string;
  /**
   * BK-1 (D-147): the route answers a member whose role requires two-step
   * verification they have not set up yet, whom the principal gate refuses
   * every other route (403 TWO_FACTOR_SETUP_REQUIRED, as withApi). Only a
   * read that tells the client to send them to set it up (the shell); never
   * a write. Default false.
   */
  beforeTwoFactorSetup?: boolean;
  idempotency?: Idempotency;
  rateLimit?: RateLimit;
  /** "public" routes are part of the developer surface (API keys); default "internal". */
  exposure?: Exposure;
  tags: readonly [string, ...string[]];
  summary: string;
  description?: string;
  /** R-11: the route is on its way out (headers on every answer, `deprecated` in the document). */
  deprecated?: Deprecation;
  /** Success status; default 200. `[201, 200]`: a create that may be a replay (R-14). */
  status?: ContractStatus;
  /** R-16: the largest body in bytes; default DEFAULT_BODY_LIMIT (1 MiB). Writes only. */
  bodyLimit?: number;
  /**
   * R-26: headers the route reads beyond its principal's credentials, for the
   * document (the pipeline or the handler checks them, D-16): a tenant route
   * an anonymous caller reaches names `X-Tenant-Handle`, the sign-up poll
   * `X-Signup-Token`. A member route's `X-Tenant-Handle` is documented
   * without this.
   */
  headers?: readonly HeaderDoc[];
  params?: ObjectSchema;
  querystring?: ObjectSchema;
  body?: z.ZodType;
  /** The `data` inside the success envelope. */
  response: z.ZodType;
}

declare const CONTRACT_BRAND: unique symbol;

/** `S[K]` when S declares K (optional or not), else `unknown`. */
type FieldOf<S, K extends string> = S extends { [P in K]?: infer V } ? V : unknown;
/** V where it is a T (distributing over unions), else the default D. */
type OrDefault<V, T, D> = V extends T ? V : D;

type ContractDefaults<S> = {
  exposure: OrDefault<FieldOf<S, "exposure">, Exposure, "internal">;
  status: OrDefault<FieldOf<S, "status">, ContractStatus, 200>;
  permissionMode: OrDefault<FieldOf<S, "permissionMode">, PermissionMode, "any">;
  bodyLimit: number;
};

/** A defined route: the spec with its defaults applied. */
export type RouteContract<S extends RouteSpec = RouteSpec> = Readonly<
  Omit<S, keyof ContractDefaults<S>> & ContractDefaults<S>
> & { readonly [CONTRACT_BRAND]: true };

export type AnyRouteContract = RouteContract<RouteSpec>;

/** What a handler sees after validation. */
export type ContractParams<C> = C extends { params: infer P extends z.ZodType } ? z.output<P> : Record<string, never>;
export type ContractQuery<C> = C extends { querystring: infer Q extends z.ZodType } ? z.output<Q> : Record<string, never>;
export type ContractBody<C> = C extends { body: infer B extends z.ZodType } ? z.output<B> : undefined;
/**
 * What a handler returns as `data`: the response schema's input. The schema
 * turns it into the wire form on the way out (numbers into decimal strings,
 * instants into UTC), so a handler hands over what its services keep.
 */
export type ContractData<C> = C extends { response: infer R extends z.ZodType } ? Handed<z.input<R>> : never;

/**
 * The schema's input as a handler hands it over: a loose object's `[key:
 * string]: unknown` dropped (deeply), so a Posify DTO interface, which has no
 * index signature, is accepted; its undeclared fields still pass through and
 * the declared ones are checked on the way out.
 */
export type Handed<T> = T extends ReadonlyArray<infer U>
  ? ReadonlyArray<Handed<U>>
  : T extends object
    ? { [K in keyof T as string extends K ? never : number extends K ? never : symbol extends K ? never : K]: Handed<T[K]> }
    : T;
/** What a client receives as `data`. */
export type ContractWireData<C> = C extends { response: infer R extends z.ZodType } ? z.output<R> : never;

/** Compile-time check that `params` matches the path's `:name` segments. */
type ParamsFor<S extends RouteSpec> = [PathParamNames<S["path"]>] extends [never]
  ? { params?: undefined }
  : { params: z.ZodObject<{ [K in PathParamNames<S["path"]>]: z.ZodType }> };

type NoBodyOnGet<S extends RouteSpec> = S["method"] extends "GET" ? { body?: undefined } : unknown;
type NoIdempotencyOnGet<S extends RouteSpec> = S["method"] extends "GET" ? { idempotency?: undefined } : unknown;

export type CheckedSpec<S extends RouteSpec> = S & ParamsFor<S> & NoBodyOnGet<S> & NoIdempotencyOnGet<S>;

export class ContractDefinitionError extends Error {
  constructor(id: string, problem: string) {
    super(`defineRoute(${id}): ${problem}`);
    this.name = "ContractDefinitionError";
  }
}

const ID_PATTERN = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** The statuses a contract answers with, the first one for a first answer. */
export function contractStatuses(contract: Pick<RouteSpec, "status">): readonly SuccessStatus[] {
  const status = contract.status ?? 200;
  return typeof status === "number" ? [status] : status;
}

/**
 * The status a replay of a stored answer goes out with (R-14): a contract
 * declaring `[201, 200]` answers a replayed 201 with 200, anything else as stored.
 */
export function replayStatus(contract: Pick<RouteSpec, "status">, storedStatus: number): number {
  const statuses = contractStatuses(contract);
  return statuses.length > 1 && storedStatus === statuses[0] ? statuses[1]! : storedStatus;
}

/** The prefix a path is under, or null. */
export function apiPrefixOf(path: string): ApiPrefix | null {
  return API_PREFIXES.find((prefix) => path === prefix || path.startsWith(`${prefix}/`)) ?? null;
}
const PATH_PARAM = /:([A-Za-z_][A-Za-z0-9_]*)/g;

function validateSpec(spec: RouteSpec): void {
  const fail = (problem: string): never => {
    throw new ContractDefinitionError(spec.id, problem);
  };
  if (!ID_PATTERN.test(spec.id)) fail('id must be dotted lower camel case, e.g. "pos.sales.create"');
  if (!HTTP_METHODS.includes(spec.method)) fail(`unknown method ${String(spec.method)}`);
  const prefix = apiPrefixOf(spec.path);
  if (!prefix) fail(`path must be under one of ${API_PREFIXES.join(", ")}`);
  if (spec.path.length > prefix!.length + 1 && spec.path.endsWith("/")) fail("path must not end with /");

  if (spec.auth.length === 0) fail("auth must name at least one principal kind");
  if (new Set(spec.auth).size !== spec.auth.length) fail("auth lists a kind twice");
  for (const kind of spec.auth) {
    if (!AUTH_KINDS.includes(kind)) fail(`unknown auth kind "${String(kind)}"`);
    if ((RESERVED_AUTH_KINDS as readonly string[]).includes(kind)) {
      fail(`auth kind "${kind}" is reserved for a later phase`);
    }
  }
  const allowsAnonymous = spec.auth.includes("anonymous");

  if (spec.permission !== undefined) {
    const keys = typeof spec.permission === "string" ? [spec.permission] : spec.permission;
    if (keys.length === 0 || keys.some((key) => typeof key !== "string" || key.trim() === "")) {
      fail("permission must be non-empty key(s)");
    }
    if (allowsAnonymous) fail("permission needs a signed-in principal; remove anonymous from auth");
  }
  if (spec.permissionMode !== undefined && spec.permission === undefined) fail("permissionMode without permission");

  if (spec.idempotency !== undefined) {
    if (!WRITE_METHODS.has(spec.method)) fail("idempotency applies to writes only");
    if (allowsAnonymous) fail("idempotency keys are scoped to a principal; remove anonymous from auth");
  }
  if (spec.method === "GET" && spec.body !== undefined) fail("GET routes take no body");
  if (spec.rateLimit !== undefined) {
    if (!spec.rateLimit.action) fail("rateLimit.action is required");
    if (spec.rateLimit.preset !== undefined && !RATE_LIMIT_PRESETS.includes(spec.rateLimit.preset)) {
      fail(`unknown rate-limit preset "${spec.rateLimit.preset}"`);
    }
  }
  if (spec.module !== undefined && !MODULE_PATTERN.test(spec.module)) fail(`module "${spec.module}" is not a module key`);
  if (spec.beforeTwoFactorSetup) {
    if (spec.method !== "GET") fail("beforeTwoFactorSetup is for a read (GET): nothing is written before two-step is set up");
    if (!spec.auth.includes("member")) fail("beforeTwoFactorSetup concerns members: add member to auth");
  }
  if (spec.status !== undefined) {
    const ok =
      typeof spec.status === "number"
        ? [200, 201, 202].includes(spec.status)
        : Array.isArray(spec.status) && spec.status.length === 2 && spec.status[0] === 201 && spec.status[1] === 200;
    if (!ok) fail("status must be 200, 201, 202 or [201, 200]");
    if (Array.isArray(spec.status) && !WRITE_METHODS.has(spec.method)) fail("[201, 200] is for a create, a write");
  }
  if (spec.bodyLimit !== undefined) {
    if (!Number.isInteger(spec.bodyLimit) || spec.bodyLimit < 1 || spec.bodyLimit > MAX_BODY_LIMIT) fail(`bodyLimit must be 1 to ${MAX_BODY_LIMIT} bytes`);
    if (!WRITE_METHODS.has(spec.method)) fail("bodyLimit applies to writes only");
  }
  if (spec.deprecated !== undefined) {
    const { since, sunset, successor } = spec.deprecated;
    if (!DAY_PATTERN.test(since) || Number.isNaN(Date.parse(`${since}T00:00:00Z`))) fail("deprecated.since must be a YYYY-MM-DD date");
    if (sunset !== undefined && (!DAY_PATTERN.test(sunset) || sunset < since)) fail("deprecated.sunset must be a YYYY-MM-DD date after since");
    if (successor !== undefined && !apiPrefixOf(successor)) fail("deprecated.successor must be a path under an API prefix");
  }
  for (const header of spec.headers ?? []) {
    if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(header.name) || !header.description.trim()) fail(`header ${header.name} needs a name and a description`);
  }
  if (spec.tags.length === 0) fail("tags must name at least one tag");
  if (!spec.summary.trim()) fail("summary is required");
  if (!(spec.response instanceof z.ZodType)) fail("response must be a Zod schema");

  const pathParams = [...spec.path.matchAll(PATH_PARAM)].map((match) => match[1]!).sort();
  const schemaParams = spec.params ? Object.keys(spec.params.shape).sort() : [];
  if (pathParams.join(",") !== schemaParams.join(",")) {
    fail(`params schema keys [${schemaParams.join(", ")}] must match the path's [${pathParams.join(", ")}]`);
  }
}

function normalize<S extends RouteSpec>(spec: S): RouteContract<S> {
  return Object.freeze({
    ...spec,
    exposure: spec.exposure ?? "internal",
    status: spec.status ?? 200,
    permissionMode: spec.permissionMode ?? "any",
    bodyLimit: spec.bodyLimit ?? DEFAULT_BODY_LIMIT,
  }) as unknown as RouteContract<S>;
}

const METHOD_ORDER: Record<HttpMethod, number> = { GET: 0, POST: 1, PUT: 2, PATCH: 3, DELETE: 4 };

/** Contracts in a stable order: by path, then method. */
export function sortContracts<C extends AnyRouteContract>(contracts: Iterable<C>): C[] {
  return [...contracts].sort((a, b) =>
    a.path === b.path ? METHOD_ORDER[a.method] - METHOD_ORDER[b.method] : a.path < b.path ? -1 : 1,
  );
}

export interface ContractRegistry {
  add(contract: AnyRouteContract): void;
  get(id: string): AnyRouteContract | undefined;
  /** Every contract, sorted by path then method. */
  list(): AnyRouteContract[];
  readonly size: number;
}

export function createContractRegistry(): ContractRegistry {
  const byId = new Map<string, AnyRouteContract>();
  const byRoute = new Map<string, string>();
  return {
    add(contract) {
      if (byId.has(contract.id)) throw new ContractDefinitionError(contract.id, "id already registered");
      const route = `${contract.method} ${contract.path.replace(PATH_PARAM, ":")}`;
      const clash = byRoute.get(route);
      if (clash) throw new ContractDefinitionError(contract.id, `${route} is already defined by ${clash}`);
      byId.set(contract.id, contract);
      byRoute.set(route, contract.id);
    },
    get: (id) => byId.get(id),
    list: () => sortContracts(byId.values()),
    get size() {
      return byId.size;
    },
  };
}

/** Every contract the package defines; the OpenAPI build and the API read it. */
export const contractRegistry: ContractRegistry = createContractRegistry();

export interface DefineRouteOptions {
  /** Where to register; `false` defines without registering (tests). Default: `contractRegistry`. */
  registry?: ContractRegistry | false;
}

/**
 * Define a route contract and register it. Throws `ContractDefinitionError`
 * for a contract the pipeline could not honour (reserved auth kinds, a
 * permission on an anonymous route, idempotency on a read, params that do not
 * match the path, a duplicate id or route).
 */
export function defineRoute<const S extends RouteSpec>(
  spec: CheckedSpec<S>,
  options: DefineRouteOptions = {},
): RouteContract<S> {
  validateSpec(spec);
  const contract = normalize<S>(spec);
  const registry = options.registry ?? contractRegistry;
  if (registry) registry.add(contract as unknown as AnyRouteContract);
  return contract;
}

export function isRouteContract(value: unknown): value is AnyRouteContract {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { id?: unknown }).id === "string" &&
    typeof (value as { path?: unknown }).path === "string" &&
    (value as { response?: unknown }).response instanceof z.ZodType
  );
}

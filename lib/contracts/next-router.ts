import "server-only";

import type { NextRequest } from "next/server";
import type * as z from "zod";
import { AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { withApi, type ApiSession } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { createAuditContext, type AuditContext } from "@/lib/audit";
import { assertFeature } from "@/lib/business-type";
import { inventoryActorOf, inventoryViewerOf, type InventoryActor, type InventoryViewer } from "@/lib/inventory/inventory-actor";
import type { ContractMethod, RouteSpec } from "./route";

/**
 * BT port: serves posmic route contracts from one Next catch-all route per area (`app/api/<area>/[[...path]]/route.ts`).
 * Posmic's `/api/v1/<area>/…` is `/api/<area>/…` here. Each request: a signed-in user, the area's feature
 * (`assertFeature`, 403 when closed), the contract's permission (any of a list), then its params, query and body
 * parsed with its zod schemas. The handler's answer goes out as Posify's `{ success, data }`.
 */

export interface ContractCall<P = Record<string, string>, Q = Record<string, unknown>, B = unknown> {
  request: NextRequest;
  session: ApiSession;
  params: P;
  query: Q;
  body: B;
  audit: AuditContext;
  viewer: InventoryViewer;
  actor: InventoryActor;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ContractHandler = (call: ContractCall<any, any, any>) => Promise<unknown>;

export interface ContractRouterOptions {
  /** A feature key (`hasFeature`), or a function that decides per contract; null: open. */
  feature: string | null | ((contract: RouteSpec) => string | null);
  contracts: readonly RouteSpec[];
  handlers: Record<string, ContractHandler>;
  /** Rate limit bucket prefix. */
  area: string;
}

function patternOf(path: string): string[] {
  return path.replace(/^\/api\/v1\//, "").split("/").filter(Boolean);
}

function match(contract: RouteSpec, segments: string[]): Record<string, string> | null {
  const pattern = patternOf(contract.path);
  if (pattern.length !== segments.length) return null;
  const params: Record<string, string> = {};
  for (let index = 0; index < pattern.length; index += 1) {
    const part = pattern[index]!;
    const segment = decodeURIComponent(segments[index]!);
    if (part.startsWith(":")) params[part.slice(1)] = segment;
    else if (part !== segment) return null;
  }
  return params;
}

function literalCount(contract: RouteSpec): number {
  return patternOf(contract.path).filter((part) => !part.startsWith(":")).length;
}

function parse<T>(schema: z.ZodType | undefined, value: unknown): T {
  if (!schema) return value as T;
  const result = schema.safeParse(value);
  if (!result.success) {
    const fields: Record<string, string[]> = {};
    for (const issue of result.error.issues) {
      const key = issue.path.join(".") || "_root";
      (fields[key] ??= []).push(issue.message);
    }
    throw new ValidationError(fields);
  }
  return result.data as T;
}

export function contractRouter(options: ContractRouterOptions) {
  const byMethod = new Map<ContractMethod, RouteSpec[]>();
  for (const contract of options.contracts) {
    const list = byMethod.get(contract.method) ?? [];
    list.push(contract);
    byMethod.set(contract.method, list);
  }
  for (const list of byMethod.values()) list.sort((a, b) => literalCount(b) - literalCount(a));

  const serve = (method: ContractMethod) =>
    withApi<{ path?: string[] }>(
      { auth: "user", rateLimit: { action: `${options.area}:${method === "GET" ? "read" : "write"}`, preset: method === "GET" ? "lenient" : "moderate" } },
      async ({ request, params, session, permissions }) => {
        const segments = [options.area, ...(params.path ?? [])];
        let found: { contract: RouteSpec; params: Record<string, string> } | null = null;
        for (const contract of byMethod.get(method) ?? []) {
          const hit = match(contract, segments);
          if (hit) {
            found = { contract, params: hit };
            break;
          }
        }
        if (!found) throw new NotFoundError("Route");
        const { contract } = found;
        const feature = typeof options.feature === "function" ? options.feature(contract) : options.feature;
        if (feature) await assertFeature(feature);
        if (contract.permission && !hasPermission(permissions, contract.permission)) {
          throw new AuthorizationError("You do not have permission to do that");
        }
        const handler = options.handlers[contract.id];
        if (!handler) throw new NotFoundError("Route");
        const call: ContractCall = {
          request,
          session,
          params: parse(contract.params, found.params),
          query: contract.querystring ? validateQuery(request, contract.querystring as never) : {},
          body: method === "GET" || method === "DELETE" ? undefined : contract.body ? await validateBody(request, contract.body as never) : undefined,
          audit: createAuditContext(request, session),
          viewer: inventoryViewerOf(session.user),
          actor: inventoryActorOf(request, session),
        };
        const answer = await handler(call);
        if (answer instanceof Response) return answer;
        return successResponse(answer ?? null);
      },
    );

  return { GET: serve("GET"), POST: serve("POST"), PUT: serve("PUT"), PATCH: serve("PATCH"), DELETE: serve("DELETE") };
}

import "server-only";

import type { NextRequest } from "next/server";
import type * as z from "zod";
import { hasPermission } from "@/lib/access/permissions";
import { assertRegisterAccess, scopeOf, type LocationScope } from "@/lib/access/scope";
import { ValidationError } from "@/lib/api/errors";
import type { ApiSession } from "@/lib/api/handler";
import type { RateLimitPreset } from "@/lib/api/rate-limit-middleware";
import { formatZodErrors } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { posActorOf } from "@/lib/pos/pos-actor";
import type { PosOperator } from "@/lib/pos/operator";
import { IdSchema, TAB_REGISTER_HEADER, type RestaurantContract } from "./contracts";
import type { RestaurantActor, TabActor } from "./restaurant-actor";
import { assertRegisterNamed, type TabLineView, type TabView } from "./tab-store";

/**
 * What every restaurant route handler (`app/api/restaurant/**`) shares, Posmic's `modules/restaurant/routes.ts`
 * helpers in this app's terms: the gate a contract asks for, its params and cursors read, and who is acting. HTTP only:
 * the rules are the services' (lib/restaurant/*), which check the branch scope of every record they touch.
 */

/** `withApi`'s options for a contract: a signed-in account holding its keys, rate limited per person. */
export function gateOf(contract: RestaurantContract): {
  auth: "user";
  permission: readonly string[];
  permissionMode: "any" | "all";
  rateLimit: { action: string; preset: RateLimitPreset };
  requestScope?: boolean;
} {
  return {
    auth: "user",
    permission: contract.permission,
    permissionMode: contract.permissionMode ?? "any",
    rateLimit: contract.rateLimit,
    ...(contract.requestScope ? { requestScope: true } : {}),
  };
}

/**
 * The gate of a write to the restaurant's shared setup (floors, tables, sections, stations): `gateOf`, and on a demo
 * deployment a refusal, as the other settings writes are (tests/demo-mode-routes.json: "settings").
 */
export function setupGateOf(contract: RestaurantContract): ReturnType<typeof gateOf> & { demo: "block-mutations" } {
  return { ...gateOf(contract), demo: "block-mutations" };
}

/** The route's dynamic segments, checked by the contract's schema (400 before any read). */
export function validateParams<T extends z.ZodType>(params: unknown, schema: T): z.infer<T> {
  const result = schema.safeParse(params);
  if (!result.success) throw new ValidationError(formatZodErrors(result.error));
  return result.data;
}

/** A list page's `nextCursor`: the key the service hands back, opaque on the wire. */
export function encodeCursor(key: object): string {
  return Buffer.from(JSON.stringify(key), "utf8").toString("base64url");
}

/** The key a `cursor` holds, checked by its schema; a cursor that does not read is a 400. */
export function decodeCursor<T extends z.ZodType>(cursor: string | undefined, schema: T): z.infer<T> | null {
  if (!cursor) return null;
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw new ValidationError({ cursor: ["Unknown page"] });
  }
  const result = schema.safeParse(value);
  if (!result.success) throw new ValidationError({ cursor: ["Unknown page"] });
  return result.data;
}

/** A tab line on the wire: how it was priced and a combo's parts stay on the server (TabLineView says so). */
export type TabLineWire = Omit<TabLineView, "priceSource" | "combo">;

/** A tab as the till reads it. */
export function tabWire(tab: TabView): Omit<TabView, "lines"> & { lines: TabLineWire[] } {
  return { ...tab, lines: tab.lines.map(({ priceSource: _priceSource, combo: _combo, ...line }) => line) };
}

/** A manager in the back office (`restaurant.manage`, the gate's), within the branches they work at. */
export function manageActorOf(request: NextRequest, session: ApiSession): RestaurantActor {
  return { userId: session.user.id, scope: scopeOf(session.user), audit: createAuditContext(request, session) };
}

const mayManage = (operator: PosOperator) => operator.isOwner || hasPermission(operator.permissions, "restaurant.manage");

/**
 * Who reads the floor, the kitchen set-up or the tabs list: the person at the till (the colleague switched in, else the
 * signed-in account), within their branches. Switched-off floors, tables and stations are the set-up screen's: only to
 * who may change them.
 */
export async function readerOf(request: NextRequest, session: ApiSession): Promise<{ operator: PosOperator; scope: LocationScope; mayManage: boolean }> {
  const { operator } = await posActorOf(request, session);
  return { operator, scope: scopeOf(operator), mayManage: mayManage(operator) };
}

export function includeInactive(asked: string | undefined, reader: { mayManage: boolean }): boolean {
  return asked === "true" && reader.mayManage;
}

/**
 * The register a till names in `X-Register-Id` (Posmic takes it from a paired till's device): a valid id (else 400) of
 * a register the person may work at (else 403); null when the header is absent.
 */
export function tillRegisterOf(request: NextRequest, operator: PosOperator): string | null {
  const named = request.headers.get(TAB_REGISTER_HEADER)?.trim();
  if (!named) return null;
  const parsed = IdSchema.safeParse(named);
  if (!parsed.success) throw new ValidationError({ [TAB_REGISTER_HEADER]: ["Not a valid id"] });
  assertRegisterAccess(scopeOf(operator), parsed.data);
  return parsed.data;
}

/** Who works at the floor without writing to a tab (clearing a table): the person at the till, their till if named. */
export async function floorWorkerOf(request: NextRequest, session: ApiSession): Promise<TabActor> {
  const pos = await posActorOf(request, session);
  return {
    operator: pos.operator,
    sessionUserId: pos.sessionUserId,
    audit: pos.audit,
    actor: pos.operator.switched ? { kind: "operator", id: pos.operator.id } : { kind: "member", id: session.user.id },
    registerId: tillRegisterOf(request, pos.operator),
  };
}

/**
 * Who writes to a tab: the person at the till with their own rights, the account signed in, the audit context, the
 * actor recorded on the tab, and the till the write comes from (`X-Register-Id`). Every tab write names its till; one
 * that names none is a manager's owner override (`restaurant.manage`, audited by the service), anyone else's is 400
 * REGISTER_REQUIRED. The services then hold the till to the tab's branch and owner (lib/restaurant/tab-store.ts
 * `assertTabWriteAccess`).
 */
export async function tabActorOf(request: NextRequest, session: ApiSession): Promise<TabActor> {
  const actor = await floorWorkerOf(request, session);
  assertRegisterNamed(actor);
  return actor;
}

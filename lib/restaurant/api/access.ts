import "server-only";

import { ApiError } from "@/lib/api/errors";
import { createAuditContext, type AuditContext } from "@/lib/audit";
import { posActorOf } from "@/lib/pos/pos-actor";
import type { PosOperator } from "@/lib/pos/operator";
import type { LocationScope } from "@/lib/access/scope";
import type { PortRequest } from "./router";

/**
 * BT port wave 8: posmic apps/api's access helpers (`memberSession`, `tillActor`, …) on Posify's session. Posify has
 * one principal, the signed-in account (no paired devices, no API keys): a till's operator is the colleague switched in
 * with their PIN (lib/pos/operator.ts), else the account itself.
 */

export interface MemberSession {
  user: PortRequest["session"]["user"] & { id: string; isOwner: boolean; permissions: string[] };
}

export async function memberSession(request: PortRequest): Promise<MemberSession> {
  const user = request.session.user as MemberSession["user"];
  return { user: { ...user, isOwner: Boolean(user.isOwner), permissions: [...request.permissions] } };
}

export function principalOf(_request: PortRequest): { kind: "member" | "device"; deviceId: string | null } {
  return { kind: "member", deviceId: null };
}

export function tenantOf(_request: PortRequest): { handle: string } {
  return { handle: "" };
}

export function auditContextOf(request: PortRequest, _user?: unknown): AuditContext {
  return createAuditContext(request.next, request.session as Parameters<typeof createAuditContext>[1]);
}

export interface TillActor {
  operator: PosOperator;
  sessionUserId: string;
  audit: AuditContext;
  viewer: { userId: string; scope: LocationScope; permissions: readonly string[] };
  device: { registerId: string | null } | null;
}

/** The person at the till: the switched-in colleague, else the account. `posAccess` asks for the till's key too. */
export async function tillActor(request: PortRequest, options: { posAccess?: boolean } = {}): Promise<TillActor> {
  const actor = await posActorOf(request.next, request.session as Parameters<typeof posActorOf>[1]);
  if (options.posAccess !== false && !actor.operator.isOwner && !actor.operator.permissions.includes("pos.access")) {
    throw new ApiError("You cannot use the POS", 403, "FORBIDDEN");
  }
  return { operator: actor.operator, sessionUserId: actor.sessionUserId, audit: actor.audit, viewer: actor.viewer, device: null };
}

export function documentActorOf(actor: TillActor): { kind: "member" | "operator"; id: string } {
  return actor.operator.id === actor.sessionUserId ? { kind: "member", id: actor.operator.id } : { kind: "operator", id: actor.operator.id };
}

/** Paired screens (kitchen displays, order boards) are not in Posify: a screen opens signed in. */
function noPairing(): never {
  throw new ApiError("Pairing a screen is not available: open the screen signed in", 400, "NOT_AVAILABLE");
}
export const createDevice = async (..._args: unknown[]): Promise<{ device: any; pairing: { code: string; expiresAt: Date } }> => noPairing();
export const pairDevice = async (..._args: unknown[]): Promise<{ token: string; device: any }> => noPairing();
export const readDevice = async (..._args: unknown[]): Promise<any> => noPairing();
export const deviceView = (device: unknown): any => device;
export const qrPayload = (..._args: unknown[]): string => "";

/** BT port wave 3: posmic's `requestCookiesOf`: the request's cookies (the B2B portal's session). */
export function requestCookiesOf(request: PortRequest): { get(name: string): { value: string } | undefined } {
  return request.next.cookies;
}

/** BT port wave 3: posmic's `auditOriginOf`: where a request came from, for an audit row with no member. */
export function auditOriginOf(request: PortRequest): NonNullable<AuditContext["origin"]> {
  const url = new URL(request.next.url);
  return { ip: request.scope.ip ?? undefined, method: request.next.method, path: url.pathname, userAgent: request.headers["user-agent"] };
}

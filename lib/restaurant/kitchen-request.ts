import "server-only";

import type { NextRequest } from "next/server";
import { AuthenticationError, AuthorizationError } from "@/lib/api/errors";
import type { ApiSession } from "@/lib/api/handler";
import { rateLimitByDevice, rateLimitByIP, rateLimitByUser, type RateLimitPreset } from "@/lib/api/rate-limit-middleware";
import { hasPermission } from "@/lib/access/permissions";
import { scopeOf } from "@/lib/access/scope";
import { createAuditContext, createSystemAuditContext } from "@/lib/audit";
import { posActorOf } from "@/lib/pos/pos-actor";
import { kitchenScreenOperator, type KitchenScreen } from "./kitchen-screen";
import { KITCHEN_SCREEN_COOKIE, authenticateKitchenScreen } from "./kitchen-screens";
import type { RestaurantActor, TabActor } from "./restaurant-actor";
import { assertRestaurantOn } from "./restaurant-switch";

/**
 * Who calls a kitchen route (app/api/restaurant/kitchen/**), built from the request, never from a body (Posmic's
 * `kitchenActor`, `kitchenWriter` and `tabActor` in apps/api/src/modules/restaurant/routes.ts).
 *
 * - A signed-in person: the till's operator (a colleague switched in with their PIN, else the account; lib/pos/operator.ts),
 *   held to the route's keys by their own rights, not to the till's `pos.access`, so a cook who holds the kitchen
 *   display's key alone works the board.
 * - No one signed in: a paired kitchen screen, by its httpOnly cookie, as a kitchen hand of its branch alone
 *   (kitchen-screen.ts). Its writes are the Activity log's system actor's.
 *
 * Routes that only a person may call (print claims, sold out, screens' set-up) ask for `auth: "user"` in `withApi`
 * instead; the routes a screen may call ask for `auth: "optional"` and come here. Every one is refused while Settings →
 * Restaurant is switched off (409 `RESTAURANT_OFF`), as the tab services are.
 */

export type KitchenCaller = Pick<TabActor, "operator" | "audit"> & { screen: KitchenScreen | null };

/** The route's rate limit: its bucket's name and size. */
export interface KitchenRateLimit {
  action: string;
  preset: RateLimitPreset;
}

/**
 * The buckets of the routes a screen may call: the display's reads, its moves, and a re-fire (a write that makes tickets).
 * A screen reads the board, the held courses and the set-up each time the branch's counter moves, and a busy kitchen moves it
 * every few seconds: each of the three has its own bucket (and the counter poll its own, `restaurant:changes`), so none
 * of them runs another dry, and a recall or one ticket's read is not counted against the board's.
 */
export const KITCHEN_LIMITS = {
  read: { action: "restaurant:kitchen:read", preset: "browse" },
  board: { action: "restaurant:kitchen:board", preset: "browse" },
  held: { action: "restaurant:kitchen:held", preset: "browse" },
  setup: { action: "restaurant:kitchen:setup", preset: "browse" },
  move: { action: "restaurant:kitchen:move", preset: "browse" },
  refire: { action: "restaurant:kitchen:refire", preset: "lenient" },
} as const satisfies Record<string, KitchenRateLimit>;

/**
 * The paired screen behind the request's cookie; 401 when there is none (or it was revoked).
 *
 * The request is counted here, not by `withApi` (which can only key an anonymous caller by address): a valid screen by
 * its own id, so the screens of one kitchen behind one address do not share a limit; a caller with no valid cookie by
 * address, as any anonymous call is, before it is refused.
 */
export async function kitchenScreenOf(request: NextRequest, limit: KitchenRateLimit): Promise<KitchenScreen> {
  const token = request.cookies.get(KITCHEN_SCREEN_COOKIE)?.value;
  const screen = token ? await authenticateKitchenScreen(token) : null;
  if (screen) {
    await rateLimitByDevice(request, screen.id, limit.action, limit.preset);
    return screen;
  }
  await rateLimitByIP(request, limit.preset);
  const error = new AuthenticationError("This kitchen screen is not paired or is no longer active");
  error.code = "KITCHEN_SCREEN_INVALID";
  throw error;
}

/**
 * The caller of a route a kitchen screen may call, held to `keys` (any of them): a signed-in person by their operator's
 * rights, else the paired screen (whose one key, `restaurant.kitchen`, is held to the same list). Routes call this
 * before they read their body or query, so a caller who is no one gets a 401 first; it also counts the request against
 * `limit`: a signed-in person by their account, a screen by its id, anyone else by address.
 */
export async function kitchenCallerOf(request: NextRequest, session: ApiSession | null, keys: readonly string[], limit: KitchenRateLimit): Promise<KitchenCaller> {
  await assertRestaurantOn();
  if (session) {
    await rateLimitByUser(request, session.user.id, limit.action, limit.preset);
    const actor = await posActorOf(request, session);
    if (!actor.operator.isOwner && !hasPermission(actor.operator.permissions, [...keys])) throw new AuthorizationError();
    return { operator: actor.operator, audit: actor.audit, screen: null };
  }
  const screen = await kitchenScreenOf(request, limit);
  const operator = kitchenScreenOperator(screen);
  if (!hasPermission(operator.permissions, [...keys])) throw new AuthorizationError("A kitchen screen cannot do this");
  return { operator, audit: createSystemAuditContext(), screen };
}

/** A signed-in person working tabs or the till (print claims, a tab's re-fire): as the tab services take them. */
export async function tabActorOf(request: NextRequest, session: ApiSession): Promise<TabActor> {
  await assertRestaurantOn();
  const actor = await posActorOf(request, session);
  return {
    operator: actor.operator,
    sessionUserId: actor.sessionUserId,
    audit: actor.audit,
    actor: { kind: actor.operator.switched ? "operator" : "member", id: actor.operator.id },
    registerId: null,
  };
}

/** A manager in the back office, within the branches they work at (a kitchen screen's set-up). */
export async function restaurantManagerOf(request: NextRequest, session: ApiSession): Promise<RestaurantActor> {
  await assertRestaurantOn();
  return { userId: session.user.id, scope: scopeOf(session.user), audit: createAuditContext(request, session) };
}

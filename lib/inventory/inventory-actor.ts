import type { NextRequest } from "next/server";
import { hasPermission } from "@/lib/access/permissions";
import { scopeOf, type LocationScope } from "@/lib/access/scope";
import { createAuditContext, type AuditContext } from "@/lib/audit";

/**
 * Who is asking, as every inventory service needs to know it: the branches
 * they may work at (a required argument of every list and write, BRIEF §6),
 * what they hold, and the audit context their changes are logged under.
 * Built from the session by the route or the page, never from a request body.
 */

interface SessionUserLike {
  id: string;
  name?: string | null;
  email?: string | null;
  isOwner?: boolean | null;
  roleSlug?: string | null;
  permissions: readonly string[];
  locationIds?: readonly string[];
  registerIds?: readonly string[];
}

export interface InventoryViewer {
  userId: string;
  name: string;
  scope: LocationScope;
  permissions: readonly string[];
  /** `products.view_cost`: cost and value leave the server only with it. */
  canViewCost: boolean;
}

export interface InventoryActor extends InventoryViewer {
  audit: AuditContext;
}

export function inventoryViewerOf(user: SessionUserLike): InventoryViewer {
  return {
    userId: user.id,
    name: user.name?.trim() || user.email || "",
    scope: scopeOf({
      isOwner: user.isOwner === true,
      locationIds: user.locationIds ?? [],
      registerIds: user.registerIds ?? [],
    }),
    permissions: user.permissions,
    canViewCost: hasPermission(user.permissions, "products.view_cost"),
  };
}

export function inventoryActorOf(request: NextRequest, session: { user: SessionUserLike }): InventoryActor {
  return {
    ...inventoryViewerOf(session.user),
    audit: createAuditContext(request, { user: { ...session.user, email: session.user.email ?? undefined } }),
  };
}

export function canApproveStock(viewer: Pick<InventoryViewer, "permissions">): boolean {
  return hasPermission(viewer.permissions, "inventory.approve");
}

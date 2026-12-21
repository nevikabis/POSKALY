import type { PosOperator } from "@/lib/pos/operator";

/**
 * A paired kitchen screen (Posmic RST13, RG-11, D-371), bound to one branch, works that branch's kitchen tickets with
 * no one signed in. It acts as a kitchen hand of that branch alone: the kitchen display's key (`restaurant.kitchen`) and
 * nothing else, so the kitchen services' own checks (the branch, the right to move a ticket) hold it as they hold a
 * cook. The routes read the screen's cookie (kitchen-screens.ts) and build this before any service runs.
 */
export interface KitchenScreen {
  id: string;
  name: string;
  locationId: string;
}

/** The rights a kitchen screen holds: the kitchen display's, nothing of the till's or the back office's. */
export const KITCHEN_SCREEN_PERMISSIONS = ["restaurant.kitchen"] as const;

/** The role a kitchen screen's operator reads as: no role a person holds (role slugs are a person's, never this). */
export const KITCHEN_SCREEN_ROLE = "kitchen-screen";

export function kitchenScreenOperator(screen: KitchenScreen): PosOperator {
  return {
    id: screen.id,
    name: screen.name,
    email: "",
    isOwner: false,
    roleSlug: KITCHEN_SCREEN_ROLE,
    permissions: [...KITCHEN_SCREEN_PERMISSIONS],
    locationIds: [screen.locationId],
    registerIds: [],
    switched: false,
  };
}

/** The operator is a paired kitchen screen, not a member of staff. */
export function isKitchenScreen(operator: Pick<PosOperator, "roleSlug">): boolean {
  return operator.roleSlug === KITCHEN_SCREEN_ROLE;
}

/** The member of staff behind a kitchen write, for the columns that name one (`refired_by`); null for a kitchen screen. */
export function staffIdOf(operator: Pick<PosOperator, "id" | "roleSlug">): string | null {
  return isKitchenScreen(operator) ? null : operator.id;
}

/** What a kitchen screen's Activity log entries carry, so a line that names no one on staff still says which screen; nothing for a person. */
export function screenAuditMetadataOf(operator: Pick<PosOperator, "id" | "name" | "roleSlug">): { screenId: string; screenName: string } | Record<string, never> {
  return isKitchenScreen(operator) ? { screenId: operator.id, screenName: operator.name } : {};
}

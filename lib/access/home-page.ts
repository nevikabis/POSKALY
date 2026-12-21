import { hasPermission } from "@/lib/access/permissions";
import { flattenNav, NAV_GROUPS, visibleNavGroups, type NavFeature } from "@/lib/navigation/nav";

/**
 * Where a role lands after signing in (cashier dashboard audit, G10): the
 * dashboard, or straight at the till, as Square and Shopify POS can send a
 * cashier to the sell screen. Set per role (Staff → Roles); absent is the
 * dashboard. Runtime-free: the session, the sign-in pages and the role
 * editor share it.
 */
export const ROLE_HOME_PAGES = ["dashboard", "pos"] as const;
export type RoleHomePage = (typeof ROLE_HOME_PAGES)[number];

export function isRoleHomePage(value: unknown): value is RoleHomePage {
  return typeof value === "string" && (ROLE_HOME_PAGES as readonly string[]).includes(value);
}

/** A stored value as the screens read it: anything unknown is the dashboard. */
export function roleHomePageOf(value: unknown): RoleHomePage {
  return isRoleHomePage(value) ? value : "dashboard";
}

/** Opens for every account, whatever its role holds (lib/access/page-guard.ts `requireOwnAccount`). */
const NO_MENU_HOME = "/profile";

/**
 * The page a signed-in account opens on when it asked for none. The till only
 * when the role says so and the account may open it, so a role whose POS key
 * was taken away still lands somewhere it may be. A role without the dashboard
 * opens the first page of its own menu (the reports hub only when nothing else
 * is there, so an HR role opens on Employees), or its profile when it has no
 * menu. `hidden`: the parts of the menu the business switched off.
 */
export function homePathOf(user: { homePage?: string | null; permissions: readonly string[] }, hidden: readonly NavFeature[] = []): string {
  if (user.homePage === "pos" && hasPermission(user.permissions, "pos.access")) return "/pos";
  if (hasPermission(user.permissions, "dashboard.view")) return "/dashboard";
  const pages = flattenNav(visibleNavGroups(user.permissions, NAV_GROUPS, hidden));
  return (pages.find((page) => page.key !== "reports") ?? pages[0])?.href ?? NO_MENU_HOME;
}

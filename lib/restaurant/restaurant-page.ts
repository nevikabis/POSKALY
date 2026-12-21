import "server-only";
import { scopeOf } from "@/lib/access/scope";
import { workingBranchOf } from "@/lib/access/working-branch";
import type { AuthSession } from "@/lib/auth/auth";
import { listLocations } from "@/lib/locations/locations";
import { branchToOpen, firstParam, type BranchChoice } from "./restaurant-view";

/**
 * RST5 (D-330): the branch a restaurant page of a branch opens at, after the page has asked its own key
 * (`requirePermission`, in the page: tests/app-pages-guarded.test.ts reads it there; the set-up pages ask
 * `restaurant.manage`, the kitchen display `restaurant.kitchen`). The branches are the ones the person works at; the page
 * opens at the one the address names (`?branch=`), else the header's working branch, else their only branch, else none
 * (the page asks for one: UI spec S2). Whether the restaurant is switched on is the layout's question
 * (app/[locale]/(app)/restaurant/layout.tsx).
 */
export async function restaurantBranches(user: AuthSession["user"], branchParam?: string | string[]): Promise<{ branches: BranchChoice[]; branch: BranchChoice | null }> {
  const [locations, working] = await Promise.all([listLocations(scopeOf(user), { includeInactive: false }), workingBranchOf(user)]);
  const branches = locations.map(({ id, name }) => ({ id, name }));
  return { branches, branch: branchToOpen(branches, firstParam(branchParam), working) };
}

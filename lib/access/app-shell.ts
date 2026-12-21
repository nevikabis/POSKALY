import "server-only";

import { scopeOf } from "@/lib/access/scope";
import { workingBranchOf } from "@/lib/access/working-branch";
import type { AuthSession } from "@/lib/auth/auth";
import { listLocations } from "@/lib/locations/locations";
import { hiddenNavFeatures } from "@/lib/navigation/nav-features";

/**
 * What the signed-in shell (app/[locale]/(app)/layout.tsx) reads for the
 * header and the menu: the branches the person may switch between (G7), the
 * one they work at now, and the menu entries Settings → Accounting took out.
 */
export async function appShellData(user: AuthSession["user"]) {
  const [branches, workingBranch, hiddenFeatures] = await Promise.all([
    listLocations(scopeOf(user), { includeInactive: false }).catch(() => []),
    workingBranchOf(user),
    hiddenNavFeatures().catch(() => []),
  ]);
  return {
    branches: branches.map((branch) => ({ id: branch.id, name: branch.name })),
    workingBranch,
    hiddenFeatures,
  };
}

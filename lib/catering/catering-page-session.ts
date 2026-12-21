import "server-only";
import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/access/page-guard";
import type { PermissionRequirement } from "@/lib/access/permissions";
import { appShellData } from "@/lib/access/app-shell";
import type { AuthSession } from "@/lib/auth/auth";
import { hasFeature } from "@/lib/business-type";

/**
 * Catering port (posmic D-805–D-808): posmic's catering pages call `requirePermission(locale, keys, mode, { module, feature })`
 * and read their session's shell (branches, working branch). Posify's are read here into the same shape (`session.shell`), as
 * lib/hotel/hotel-page-session.ts does. A shop of another type gets a 404: the page's feature (`catering.events`, or the
 * `catering.production` / `catering.logistics` it names) must be open.
 */
export type CateringPageSession = AuthSession & {
  shell: { branches: Array<{ id: string; name: string }>; workingBranchId: string | null };
};

export async function cateringPageSession(
  locale: string,
  permission: PermissionRequirement,
  mode: "any" | "all" = "any",
  options: { module?: string; feature?: string } = {},
): Promise<CateringPageSession> {
  if (!(await hasFeature(options.feature ?? "catering.events"))) notFound();
  const auth = await requirePermission(locale, permission, mode);
  const shellData = await appShellData(auth.user);
  return { ...auth, shell: { branches: shellData.branches.map((branch) => ({ id: branch.id, name: branch.name })), workingBranchId: shellData.workingBranch } };
}

import "server-only";
import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/access/page-guard";
import type { PermissionRequirement } from "@/lib/access/permissions";
import { appShellData } from "@/lib/access/app-shell";
import type { AuthSession } from "@/lib/auth/auth";
import { hasFeature } from "@/lib/business-type";

/**
 * BT port wave 9: posmic's hotel pages read their session's shell (branches, working branch); Posify's are read here into
 * the same shape (`session.shell`), as wave 8's restaurant pages do. A shop of another type gets a 404 (`hotel.pms`).
 */
export type HotelPageSession = AuthSession & {
  shell: { branches: Array<{ id: string; name: string }>; workingBranchId: string | null };
};

export async function hotelPageSession(locale: string, permission: PermissionRequirement): Promise<HotelPageSession> {
  if (!(await hasFeature("hotel.pms"))) notFound();
  const auth = await requirePermission(locale, permission);
  const shellData = await appShellData(auth.user);
  return { ...auth, shell: { branches: shellData.branches.map((branch) => ({ id: branch.id, name: branch.name })), workingBranchId: shellData.workingBranch } };
}

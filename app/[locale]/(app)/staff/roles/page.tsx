import { requirePermission } from "@/lib/access/page-guard";
import { mayChangeBusinessSettings } from "@/lib/access/scope";
import { RoleMatrix } from "@/components/staff/role-matrix";
import { getBusinessType } from "@/lib/business-type";
import { hiddenNavFeatures } from "@/lib/navigation/nav-features";
import { hiddenRolePermissionsForShop } from "@/lib/access/hotel-role-scope";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Staff → Roles: the role matrix. */
export default async function RolesPage({ params }: PageProps) {
  const { locale } = await params;
  const session = await requirePermission(locale, "staff.manage_roles");
  return (
    <RoleMatrix
      actorPermissions={session.user.permissions}
      actorIsOwner={session.user.isOwner}
      actorRoleId={session.user.roleId}
      actorRoleIds={(session.user.extraRoles ?? []).map((role) => role.id)}
      wholeBusiness={mayChangeBusinessSettings(session.user)}
      hiddenNavFeatures={await hiddenNavFeatures()}
      industry={await getBusinessType()}
      // Posmic D-845: a hotel's grid leaves out what it cannot use (a role keeps the hidden keys it holds).
      hiddenPermissions={await hiddenRolePermissionsForShop()}
    />
  );
}

import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { StaffListContent } from "@/components/staff/staff-list-content";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * Staff: who works here, their role, where they work, whether they can sign
 * in. A manager limited to some branches sees the staff of those branches.
 */
export default async function StaffPage({ params }: PageProps) {
  const { locale } = await params;
  const session = await requirePermission(locale, "staff.view");
  const can = (key: string) => hasPermission(session.user.permissions, key);
  return (
    <StaffListContent
      currentUserId={session.user.id}
      canManageRoles={can("staff.manage_roles")}
      // Roles review 19: each button by its own key.
      canCreate={can("staff.create")}
      canEdit={can("staff.edit")}
      canSuspend={can("staff.suspend")}
      canDelete={can("staff.delete")}
    />
  );
}

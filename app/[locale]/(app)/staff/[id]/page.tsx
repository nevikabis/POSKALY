import { requirePermission } from "@/lib/access/page-guard";
import { StaffDetail } from "@/components/staff/staff-detail";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** One staff member: person, sign-in, role and branches, register PIN, notes. */
export default async function StaffMemberPage({ params }: PageProps) {
  const { locale, id } = await params;
  const session = await requirePermission(locale, "staff.view");
  const user = session.user;
  return (
    <StaffDetail
      memberId={id}
      currentUserId={user.id}
      actorPermissions={user.permissions}
      actorIsOwner={user.isOwner}
      actorLocationIds={user.isOwner || user.locationIds.length === 0 ? null : user.locationIds}
      actorRegisterIds={user.isOwner || user.registerIds.length === 0 ? null : user.registerIds}
    />
  );
}

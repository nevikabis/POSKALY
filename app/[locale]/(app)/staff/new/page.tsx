import { requirePermission } from "@/lib/access/page-guard";
import { emailDeliveryReady } from "@/lib/auth/email-access";
import { getActivePasswordPolicy } from "@/lib/auth/auth";
import { StaffCreateForm } from "@/components/staff/staff-create-form";
import { hasPermission } from "@/lib/access/permissions";
import { scopeOf } from "@/lib/access/scope";
import { loginPrefillFor } from "@/lib/hr/employees";
import { hrOn } from "@/lib/hr/hr-switch";

interface PageProps {
  params: Promise<{ locale: string }>;
  /** HRM §4.2 "Give a login": `?employee=<id>` fills the form from that HR file. */
  searchParams: Promise<{ employee?: string }>;
}

/** Staff → Add person. */
export default async function NewStaffPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  const session = await requirePermission(locale, "staff.create");
  const user = session.user;
  const { employee } = await searchParams;
  const prefill =
    employee && hasPermission(user.permissions, "hr.manage_employees") && (await hrOn())
      ? await loginPrefillFor({ scope: scopeOf(user) }, employee)
      : null;
  return (
    <StaffCreateForm
      actorPermissions={user.permissions}
      actorIsOwner={user.isOwner}
      actorLocationIds={user.isOwner || user.locationIds.length === 0 ? null : user.locationIds}
      actorRegisterIds={user.isOwner || user.registerIds.length === 0 ? null : user.registerIds}
      emailReady={await emailDeliveryReady()}
      passwordPolicy={await getActivePasswordPolicy()}
      prefill={prefill}
    />
  );
}

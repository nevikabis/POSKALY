import { getTranslations, setRequestLocale } from "next-intl/server";
import Link from "@/components/language/link";
import { ModuleOffState } from "@/components/common/module-off-state";
import { Button } from "@/components/ui/button";
import { HrPageShell } from "@/components/hr/hr-page-shell";
import { MyWorkTabs } from "@/components/my-work/my-work-tabs";
import { requireOwnAccount } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { hrFeaturesOn, hrOn } from "@/lib/hr/hr-switch";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ tab?: string }>;
}

/**
 * My work (docs/HRM_PLAN.md P32): the signed-in person's own shifts, hours,
 * leave and payslips. Any login may open it, no permission needed; while HR
 * is switched off it says so (P37).
 */
export default async function MyWorkPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requireOwnAccount(locale);
  if (!(await hrOn())) {
    // The page keeps its own title; the card says what is off and, for whoever may, how to turn it on (B7).
    const canSwitchOn = hasPermission(session.user.permissions, "settings.hr");
    const t = await getTranslations({ locale });
    const text = (key: string, fallback: string) => (t.has(key as never) ? t(key as never) : fallback);
    return (
      <ModuleOffState
        pageTitle={text("myWork.pageTitle", "My work")}
        title={text("hr.common.off.name", "HR")}
        description={text("hr.common.off.description", "Employees, hours, leave and pay are kept, but nothing in HR can be seen or used until HR is switched on again.")}
        onLabel={text("moduleOff.on", "On")}
        offLabel={text("moduleOff.off", "Off")}
        note={canSwitchOn ? undefined : text("moduleOff.askOwner", "Ask an owner to switch it on.")}
        turnOn={
          canSwitchOn ? (
            <Button asChild>
              <Link href="/settings/hr">{text("hr.common.off.turnOn", "Switch on HR")}</Link>
            </Button>
          ) : undefined
        }
      />
    );
  }
  const { tab } = await searchParams;
  return (
    <HrPageShell page="myWork">
      <MyWorkTabs features={await hrFeaturesOn()} initialTab={tab} />
    </HrPageShell>
  );
}

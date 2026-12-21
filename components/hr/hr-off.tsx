import { Briefcase } from "@/components/icons/i/briefcase";
import { Settings } from "@/components/icons/i/settings";
import { getTranslations } from "next-intl/server";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";

/**
 * What an HR page (and My work) shows while HR is switched off in Settings →
 * HR (docs/HRM_PLAN.md D1, P37): the data is kept, and, for whoever may
 * change it, the way to the switch.
 */
export async function HrOff({ locale, canSwitchOn }: { locale: string; canSwitchOn: boolean }) {
  const t = await getTranslations({ locale });
  const text = (key: string, fallback: string) => (t.has(key as never) ? t(key as never) : fallback);
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center gap-3 py-16 text-center" data-testid="hr-off">
      <span className="bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-full">
        <Briefcase className="size-5" aria-hidden />
      </span>
      <h1 className="text-xl font-semibold tracking-tight">{text("hr.common.off.title", "HR is switched off")}</h1>
      <p className="text-muted-foreground text-sm leading-relaxed">
        {text(
          "hr.common.off.description",
          "Employees, hours, leave and pay are kept, but nothing in HR can be seen or used until HR is switched on again.",
        )}
      </p>
      {canSwitchOn ? (
        <Button asChild variant="outline">
          <Link href="/settings/hr">
            <Settings className="size-4" aria-hidden />
            {text("hr.common.off.settings", "Open Settings → HR")}
          </Link>
        </Button>
      ) : null}
    </div>
  );
}

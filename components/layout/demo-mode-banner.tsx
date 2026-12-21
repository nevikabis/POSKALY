import { useTranslations } from "next-intl";
import { FlaskConical } from "@/components/icons/i/flask-conical";

/**
 * The strip above the dashboard on a DEMO_MODE deployment: visitors are told
 * why a delete or a settings save is refused before they try one. Rendered
 * by the `(app)` layout from `isDemoModeEnabled()`, so a real deployment
 * never ships it.
 */
export function DemoModeBanner() {
  const t = useTranslations();
  return (
    <div
      role="status"
      className="flex items-center justify-center gap-2 border-b border-amber-300/60 bg-amber-50 px-4 py-1.5 text-center text-xs font-medium text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/40 dark:text-amber-200"
    >
      <FlaskConical className="size-3.5 shrink-0" aria-hidden="true" />
      <span>{t("common.demoModeBanner")}</span>
    </div>
  );
}

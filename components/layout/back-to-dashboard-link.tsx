import { useTranslations } from "next-intl";
import { Undo2 } from "@/components/icons/i/undo-2";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface BackToDashboardLinkProps {
  /** Icon only, the label kept for screen readers: the header's narrow-screen form. */
  iconOnly?: boolean;
  className?: string;
}

/**
 * The way out of a fullscreen page (the till) — it hides the sidebar, whose
 * footer button is the same link on every other screen.
 */
export function BackToDashboardLink({ iconOnly = false, className }: BackToDashboardLinkProps) {
  const t = useTranslations("common");
  return (
    <Button asChild variant="outline" size="sm" className={cn("h-9 rounded-full px-3", className)}>
      <Link href="/dashboard" aria-label={iconOnly ? t("backToDashboard") : undefined} title={t("backToDashboard")}>
        <Undo2 className={cn("h-4 w-4 rtl:-scale-x-100", !iconOnly && "mr-1.5 rtl:mr-0 rtl:ml-1.5")} aria-hidden />
        {iconOnly ? null : <span>{t("backToDashboard")}</span>}
      </Link>
    </Button>
  );
}

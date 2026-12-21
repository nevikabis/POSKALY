"use client";

/**
 * "New template": straight to a blank canvas in the open tab (main-app, owner
 * 2026-10-14) — a preset is started from its own card. It links to the
 * unsaved draft (`/invoice-templates/new`), so nothing is created until the
 * draft's first Save — which also makes it work in demo mode, where the
 * editor opens but cannot save.
 */
import { useLocale, useTranslations } from "next-intl";
import { Plus } from "@/components/icons/i/plus";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { resolveTemplateLocale } from "@/lib/invoice-templates/locale";
import type { TemplateCategory, TemplateLocale } from "@/lib/invoice-templates/types";
import { templateHref } from "../links";

/** The language a new template's text is made in: the admin's own (D-P09). */
export function useDraftLanguage(): TemplateLocale {
  return resolveTemplateLocale(useLocale());
}

export function NewTemplateButton({
  category,
  disabled,
  className,
}: {
  category: TemplateCategory;
  disabled?: boolean;
  className?: string;
}) {
  const t = useTranslations("invoiceTemplates.manager");
  const lang = useDraftLanguage();

  if (disabled) {
    return (
      <Button disabled className={className}>
        <Plus aria-hidden />
        {t("actions.new")}
      </Button>
    );
  }
  return (
    <Button asChild className={className}>
      <Link href={templateHref.create(category, { lang })}>
        <Plus aria-hidden />
        {t("actions.new")}
      </Link>
    </Button>
  );
}

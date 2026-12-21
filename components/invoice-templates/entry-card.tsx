"use client";

/**
 * The way in from Settings → Receipt (D-P08): the receipt's header, footer
 * and paper width are set there; its whole design, and the sale invoice's,
 * live on Invoice templates. A link, so it works in demo mode too.
 */
import { useTranslations } from "next-intl";
import { ArrowRight } from "@/components/icons/i/arrow-right";
import { FileText } from "@/components/icons/i/file-text";
import Link from "@/components/language/link";
import { templateHref } from "./links";

export function InvoiceTemplatesEntryCard() {
  const t = useTranslations("admin.settings.invoices.entry");
  return (
    <Link
      href={templateHref.list("receipt")}
      className="group flex items-start gap-3 rounded-xl border bg-card p-4 transition-colors hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-invoice-templates-entry=""
    >
      <FileText aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-action-ink" />
      <span className="min-w-0 flex-1 space-y-1">
        <span className="block text-sm font-semibold text-foreground">{t("title")}</span>
        <span className="block text-sm text-muted-foreground">{t("description")}</span>
        <span className="inline-flex items-center gap-1 text-sm font-medium text-action-ink">
          {t("action")}
          <ArrowRight aria-hidden className="h-4 w-4 transition-transform group-hover:translate-x-0.5 rtl:rotate-180" />
        </span>
      </span>
    </Link>
  );
}

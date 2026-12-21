"use client";

/**
 * The first card in every tab: a blank page with a plus, as a document app
 * offers "Blank document" before its templates (main-app, owner 2026-10-13).
 * It links to the unsaved blank draft, as New template does, so it works in
 * demo mode too; it is off only when the category is full.
 */
import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { IconTile } from "@/components/common/icon-tile";
import { Plus } from "@/components/icons/i/plus";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { blankDesign } from "@/lib/invoice-templates/presets";
import type { TemplateCategory } from "@/lib/invoice-templates/types";
import { cn } from "@/lib/utils";
import { templateHref } from "../links";
import { CardDetails, CardPicture, CardTitle } from "./card-parts";
import { CARD_BODY_CLASS, CARD_CLASS, CARD_FOOTER_CLASS, CARD_HOVER_CLASS, PILL_BUTTON_CLASS, THUMBNAIL_HEIGHT_CLASS } from "./card-styles";
import { useDraftLanguage } from "./new-template-button";
import { useSizeLabel } from "./template-card";

export interface BlankCardProps {
  category: TemplateCategory;
  /** The category is full: no new template can be saved into it. */
  disabled: boolean;
}

export function BlankCard({ category, disabled }: BlankCardProps) {
  const t = useTranslations("invoiceTemplates.manager");
  const lang = useDraftLanguage();
  const { canvas } = useMemo(() => blankDesign(category, lang), [category, lang]);
  const sizeLabel = useSizeLabel()(canvas);
  const href = templateHref.create(category, { lang });
  const name = t("actions.blank");

  // An empty page in the category's proportions, as the thumbnails draw theirs,
  // with a dashed edge: nothing on it yet.
  const page = (
    <div className={cn(THUMBNAIL_HEIGHT_CLASS, "flex w-full items-center justify-center")} aria-hidden>
      <div
        className={cn(
          "flex h-full max-w-full items-center justify-center rounded-[3px] border-2 border-dashed bg-white transition-colors",
          disabled ? "border-border" : "border-primary/30 group-hover/picture:border-primary/60",
        )}
        style={{ aspectRatio: `${canvas.widthMm} / ${canvas.heightMm}` }}
      >
        <IconTile icon={<Plus strokeWidth={2} />} size="lg" shape="round" className={disabled ? "text-disabled" : undefined} />
      </div>
    </div>
  );

  return (
    <article className={cn(CARD_CLASS, CARD_HOVER_CLASS)} data-blank={category}>
      <CardPicture href={disabled ? undefined : href} label={t("openTemplate", { name })}>
        {page}
      </CardPicture>

      <div className={CARD_BODY_CLASS}>
        <CardTitle name={name} />
        <CardDetails size={sizeLabel} detail={t("blankCard.description")} />

        <div className={CARD_FOOTER_CLASS}>
          {disabled ? (
            <Button size="sm" variant="secondary" className={cn(PILL_BUTTON_CLASS, "w-full")} disabled>
              <Plus aria-hidden />
              {t("blankCard.create")}
            </Button>
          ) : (
            <Button asChild size="sm" variant="secondary" className={cn(PILL_BUTTON_CLASS, "w-full")}>
              <Link href={href}>
                <Plus aria-hidden />
                {t("blankCard.create")}
              </Link>
            </Button>
          )}
        </div>
      </div>
    </article>
  );
}

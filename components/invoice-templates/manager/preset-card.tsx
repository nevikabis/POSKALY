"use client";

/**
 * A built-in preset the category has no saved template from yet, drawn as a
 * template card is (template-card.tsx): its thumbnail, the name with a Preset
 * chip, its size and what it looks like, Set as default (or Default), Edit and
 * Preview as links, and Save as template in the menu. Edit opens an unsaved draft; Set as
 * default and Save as template save the preset as a template first. Writing
 * actions are off when read-only.
 *
 * The standard preset (`standard`) is the card of what the category prints
 * with no default (presets.ts `STANDARD_PRESETS`), shown even once saved. It
 * is the Default while no template is (D-P02); its Set as default removes the
 * template default, so the standard print is used again. It is drawn in the
 * admin's language, as the till prints today's receipt in its own.
 */
import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { Eye } from "@/components/icons/i/eye";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Pencil } from "@/components/icons/i/pencil";
import { Save } from "@/components/icons/i/save";
import Link from "@/components/language/link";
import { usePrintWords } from "@/components/invoice-templates/preview/use-print-words";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { buildPresetDesign, TEMPLATE_PRESETS, type PresetKey, type PresetOptions } from "@/lib/invoice-templates/presets";
import { canvasForSize } from "@/lib/invoice-templates/canvas-sizes";
import type { TemplateCategory } from "@/lib/invoice-templates/types";
import { cn } from "@/lib/utils";
import { templateHref } from "../links";
import { CardDetails, CardPicture, CardTitle, DefaultSlot } from "./card-parts";
import { CARD_BODY_CLASS, CARD_CLASS, CARD_FOOTER_CLASS, CARD_HOVER_CLASS, PILL_BUTTON_CLASS, THUMBNAIL_HEIGHT_CLASS } from "./card-styles";
import { useDraftLanguage } from "./new-template-button";
import { useSizeLabel } from "./template-card";
import { TemplateThumbnail } from "./template-thumbnail";

// i18n-prefix: invoiceTemplates.presets.
// i18n-prefix: invoiceTemplates.manager.presetDescriptions.

export type PresetAction = "setDefault" | "save";

export interface PresetCardProps {
  presetKey: PresetKey;
  category: TemplateCategory;
  /** Nothing that writes can start (demo mode, or an account limited to some branches). */
  readOnly: boolean;
  /** The category is full: nothing can be saved into it. */
  full: boolean;
  /** An action on this preset is running. */
  busy: boolean;
  /** The category's standard print: whether it is the default. */
  standard?: { isDefault: boolean };
  /** What the business's presets are built for, so the picture is the template the preset makes. */
  presetOptions?: PresetOptions;
  onAction: (action: PresetAction, presetKey: PresetKey) => void;
}

export function PresetCard({ presetKey, category, readOnly, full, busy, standard, presetOptions, onAction }: PresetCardProps) {
  const t = useTranslations("invoiceTemplates.manager");
  const tPresets = useTranslations("invoiceTemplates.presets");
  const lang = useDraftLanguage();
  const { words } = usePrintWords(lang);
  // Memoized: the thumbnail lays the page out again whenever the design changes.
  const design = useMemo(() => (words ? buildPresetDesign(presetKey, words, presetOptions) : null), [presetKey, words, presetOptions]);
  const sizeLabel = useSizeLabel()(design?.canvas ?? canvasForSize(TEMPLATE_PRESETS[presetKey].size));
  const name = tPresets(presetKey);
  const draftHref = templateHref.create(category, { preset: presetKey, lang });
  const isDefault = Boolean(standard?.isDefault);
  // Going back to the standard print saves nothing, so a full category allows it.
  const setDefaultOff = readOnly || busy || (!standard && full);
  const saveOff = readOnly || busy || full;

  return (
    <article
      className={cn(CARD_CLASS, CARD_HOVER_CLASS, isDefault && "border-primary/50 ring-1 ring-primary/20", busy && "opacity-60")}
      data-preset={presetKey}
      data-standard={standard ? "true" : undefined}
      data-default={isDefault ? "true" : "false"}
      aria-busy={busy}
    >
      <CardPicture href={draftHref} label={t("openTemplate", { name })} hint={t("actions.edit")} busy={busy} highlighted={isDefault}>
        {design ? (
          <TemplateThumbnail design={design} category={category} className={cn(THUMBNAIL_HEIGHT_CLASS, "w-full")} />
        ) : (
          <div className={cn(THUMBNAIL_HEIGHT_CLASS, "w-full")} aria-hidden />
        )}
      </CardPicture>

      <div className={CARD_BODY_CLASS}>
        <CardTitle name={name} chip={standard ? t("builtInBadge") : t("presetBadge")} />
        <CardDetails size={sizeLabel} detail={t(`presetDescriptions.${presetKey}`)} />

        <div className={CARD_FOOTER_CLASS}>
          <DefaultSlot
            isDefault={isDefault}
            defaultLabel={t("defaultBadge")}
            setLabel={t("actions.setDefault")}
            disabled={setDefaultOff}
            onSet={() => onAction("setDefault", presetKey)}
          />
          <div className="flex items-center gap-2">
            <Button asChild size="sm" variant="secondary" className={cn(PILL_BUTTON_CLASS, "min-w-0 flex-1")}>
              <Link href={draftHref}>
                <Pencil aria-hidden />
                {t("actions.edit")}
              </Link>
            </Button>
            <Button asChild size="sm" variant="outline" className={cn(PILL_BUTTON_CLASS, "min-w-0 flex-1")}>
              <Link href={templateHref.previewPreset(presetKey, lang)}>
                <Eye aria-hidden />
                {t("actions.preview")}
              </Link>
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon-sm" variant="outline" className="shrink-0 rounded-full" aria-label={t("actions.more", { name })}>
                  <MoreHorizontal aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem disabled={saveOff} onSelect={() => onAction("save", presetKey)}>
                  <Save aria-hidden />
                  {t("actions.saveAsTemplate")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>
    </article>
  );
}

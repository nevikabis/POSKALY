"use client";

/**
 * One template in the manager (main-app's card): its thumbnail, its name, its
 * size and when it last changed, Set as default (or Default, on the one that
 * is), Edit and Preview as links (they work in demo mode too) and the rest of
 * the actions in a menu, switched off when the page is read-only.
 */
import { useLocale, useTranslations } from "next-intl";
import { Copy } from "@/components/icons/i/copy";
import { Eye } from "@/components/icons/i/eye";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Pencil } from "@/components/icons/i/pencil";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { StarOff } from "@/components/icons/i/star-off";
import { TextCursorInput } from "@/components/icons/i/text-cursor-input";
import { Trash2 } from "@/components/icons/i/trash-2";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { isCanvasSizeKey } from "@/lib/invoice-templates/canvas-sizes";
import { isPresetKey } from "@/lib/invoice-templates/presets";
import type { InvoiceTemplate } from "@/lib/invoice-templates/types";
import { cn } from "@/lib/utils";
import { templateHref } from "../links";
import { CardDetails, CardPicture, CardTitle, DefaultSlot } from "./card-parts";
import { CARD_BODY_CLASS, CARD_CLASS, CARD_FOOTER_CLASS, CARD_HOVER_CLASS, PILL_BUTTON_CLASS, THUMBNAIL_HEIGHT_CLASS } from "./card-styles";
import { TemplateThumbnail } from "./template-thumbnail";

// i18n-prefix: invoiceTemplates.manager.sizeNames.

export type TemplateAction = "rename" | "duplicate" | "setDefault" | "removeDefault" | "restorePreset" | "delete";

export interface TemplateCardProps {
  template: InvoiceTemplate;
  readOnly: boolean;
  /** An action on this template is running. */
  busy: boolean;
  onAction: (action: TemplateAction, template: InvoiceTemplate) => void;
}

/** "A4 portrait · 210 × 297 mm", or "Thermal 80 mm · 80 mm roll" for a roll. */
export function useSizeLabel() {
  const t = useTranslations("invoiceTemplates.manager");
  return (canvas: InvoiceTemplate["canvas"]) => {
    const name = isCanvasSizeKey(canvas.preset) ? t(`sizeNames.${canvas.preset}`) : t("sizeNames.custom");
    const size =
      canvas.heightMode === "auto"
        ? t("rollSize", { width: canvas.widthMm })
        : t("pageSize", { width: canvas.widthMm, height: canvas.heightMm });
    return `${name} · ${size}`;
  };
}

export function TemplateCard({ template, readOnly, busy, onAction }: TemplateCardProps) {
  const t = useTranslations("invoiceTemplates.manager");
  const locale = useLocale();
  const sizeLabel = useSizeLabel()(template.canvas);
  const canRestore = isPresetKey(template.presetKey);
  const updated = template.updatedAt ? new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(template.updatedAt)) : null;
  const disabled = readOnly || busy;

  return (
    <article
      className={cn(CARD_CLASS, CARD_HOVER_CLASS, template.isDefault && "border-primary/50 ring-1 ring-primary/20", busy && "opacity-60")}
      data-template-id={template.id}
      data-default={template.isDefault ? "true" : "false"}
      aria-busy={busy}
    >
      <CardPicture
        href={templateHref.edit(template.id)}
        label={t("openTemplate", { name: template.name })}
        hint={t("actions.edit")}
        busy={busy}
        highlighted={template.isDefault}
      >
        <TemplateThumbnail design={template} category={template.category} className={cn(THUMBNAIL_HEIGHT_CLASS, "w-full")} />
      </CardPicture>

      <div className={CARD_BODY_CLASS}>
        <CardTitle name={template.name} />
        <CardDetails size={sizeLabel} detail={updated ? t("updated", { date: updated }) : undefined} />

        <div className={CARD_FOOTER_CLASS}>
          <DefaultSlot
            isDefault={template.isDefault}
            defaultLabel={t("defaultBadge")}
            setLabel={t("actions.setDefault")}
            disabled={disabled}
            onSet={() => onAction("setDefault", template)}
          />
          <div className="flex items-center gap-2">
            <Button asChild size="sm" variant="secondary" className={cn(PILL_BUTTON_CLASS, "min-w-0 flex-1")}>
              <Link href={templateHref.edit(template.id)}>
                <Pencil aria-hidden />
                {t("actions.edit")}
              </Link>
            </Button>
            <Button asChild size="sm" variant="outline" className={cn(PILL_BUTTON_CLASS, "min-w-0 flex-1")}>
              <Link href={templateHref.preview(template.id)}>
                <Eye aria-hidden />
                {t("actions.preview")}
              </Link>
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon-sm" variant="outline" className="shrink-0 rounded-full" aria-label={t("actions.more", { name: template.name })}>
                  <MoreHorizontal aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem disabled={disabled} onSelect={() => onAction("rename", template)}>
                  <TextCursorInput aria-hidden />
                  {t("actions.rename")}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={disabled} onSelect={() => onAction("duplicate", template)}>
                  <Copy aria-hidden />
                  {t("actions.duplicate")}
                </DropdownMenuItem>
                {template.isDefault && (
                  <DropdownMenuItem disabled={disabled} onSelect={() => onAction("removeDefault", template)}>
                    <StarOff aria-hidden />
                    {t("actions.removeDefault")}
                  </DropdownMenuItem>
                )}
                {canRestore && (
                  <DropdownMenuItem disabled={disabled} onSelect={() => onAction("restorePreset", template)}>
                    <RotateCcw aria-hidden />
                    {t("actions.restorePreset")}
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" disabled={disabled} onSelect={() => onAction("delete", template)}>
                  <Trash2 aria-hidden />
                  {t("actions.delete")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>
    </article>
  );
}

"use client";

import { useTranslations } from "next-intl";
import { History } from "@/components/icons/i/history";
import { cn } from "@/lib/utils";
import { ColorField, type ColorChoice, type ColorReadout } from "@/components/common/color-field";
import { PALETTE, parseColour, type LookColourKey } from "@/lib/branding/look";
import type { LookColourEditor } from "./use-look-colours";

/** The ids the colour fields carry, so a refused Save can scroll to the first of them. */
export const colourFieldId = (key: LookColourKey) => `look-colour-${key}`;

/**
 * One of the branding colours: the kit's ColorField with the page's swatches (the draft's own colours, then the palette),
 * the contrast line under it and the reason a colour is refused. The text is the draft's; it settles to `RRGGBB` when
 * the field is left.
 */
export function LookColourField({
  editor,
  colourKey,
  label,
  elsewhere,
}: {
  editor: LookColourEditor;
  colourKey: LookColourKey;
  label: string;
  /** Both this form and someone else changed this colour since it was read: this form's value was kept. */
  elsewhere?: boolean;
}) {
  const t = useTranslations("admin.branding.look");
  const text = editor.colours[colourKey];
  const verdict = editor.verdict(colourKey);
  const problem = editor.problemFor(colourKey);
  const ratio = verdict.readable ? verdict.readable.ratio.toFixed(1) : "";

  let readout: ColorReadout | null = null;
  if (verdict.warning) readout = { tone: "warning", text: t(`warning.${verdict.warning}`) };
  else if (verdict.readable) readout = { tone: "ok", text: t(verdict.readable.words === "white" ? "readout.white" : "readout.dark", { ratio }) };

  const yours: ColorChoice[] = (
    [
      ["accent", t("yours.accent")],
      ["brandColor", t("yours.brand")],
      ["headerColour", t("yours.header")],
    ] as const
  ).flatMap(([key, name]) => {
    const parsed = parseColour(editor.colours[key]);
    return parsed.kind === "colour" ? [{ value: parsed.digits, label: name }] : [];
  });
  const palette: ColorChoice[] = PALETTE.map((swatch) => ({ value: swatch.value, label: t(`swatch.${swatch.key}`) }));

  return (
    <div className="relative" data-look-field={colourKey}>
      {elsewhere ? <ElsewhereTag className="absolute end-0 top-0" /> : null}
      <ColorField
        id={colourFieldId(colourKey)}
        label={label}
        value={text}
        defaultLabel={t("appDefault")}
        choices={{ yours, palette }}
        labels={{ brand: t("popover.brand"), custom: t("popover.custom"), yours: t("popover.yours"), palette: t("popover.palette"), useDefault: t("popover.useDefault"), eyedropper: t("popover.eyedropper") }}
        onUseDefault={() => editor.settle(colourKey, "")}
        onChange={(value) => editor.set(colourKey, value)}
        onCommit={(value) => editor.settle(colourKey, value)}
        readout={readout}
        error={problem ? t(`problem.${problem}`) : null}
      />
    </div>
  );
}

/** "Changed elsewhere too": this form kept its value over a newer one's, a pill beside the field's label, not a second help line. */
export function ElsewhereTag({ className }: { className?: string }) {
  const t = useTranslations("admin.branding.look");
  return (
    <span className={cn("inline-flex h-5 items-center gap-1 rounded-full bg-status-warning-soft px-2 text-caption text-status-warning-ink", className)}>
      <History aria-hidden className="size-3" />
      {t("changedElsewhereToo")}
    </span>
  );
}

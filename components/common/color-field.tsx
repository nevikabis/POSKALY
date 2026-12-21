"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Check } from "@/components/icons/i/check";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ColorPickerPanel } from "@/components/common/color-picker";
import { ColorSwatchPicker } from "@/components/common/color-swatch-picker";
import { cn } from "@/lib/utils";
import { toColorInputValue } from "@/lib/branding/appearance-colors";
import { DEFAULT_PRIMARY_COLOR } from "@/config/branding.config";

/**
 * The look editor's colour field (docs/web-look-editor/SPEC.md §4), in a module of its own: the preferences drawer, which
 * the till wears too, imports appearance-settings-ui.tsx and must not pay for this.
 */

/** The look keeps a colour as six digits with no `#`; the swatch and the picker read it as a colour. */
const asColour = (text: string): string => (/^[0-9a-f]{6}$/i.test(text.trim()) ? `#${text.trim()}` : text);

/** One colour a field offers by name: its `RRGGBB` (or `#rrggbb`) and the name a screen reader says. */
export interface ColorChoice {
  value: string;
  label: string;
}

/** What the readout under a colour says: a pass, a warning (amber) or an error, each with an icon and words. */
export interface ColorReadout {
  tone: "ok" | "warning" | "error";
  text: string;
}

/** The words of the swatch popover, from the screen's catalogue. */
export interface ColorFieldLabels {
  brand: string;
  custom: string;
  yours: string;
  palette: string;
  useDefault: string;
  eyedropper: string;
}

/** The browser's eyedropper (Chromium), where it exists. */
type EyeDropperLike = { open: () => Promise<{ sRGBHex: string }> };
const eyeDropperOf = (): (new () => EyeDropperLike) | null =>
  typeof window === "undefined" ? null : ((window as unknown as { EyeDropper?: new () => EyeDropperLike }).EyeDropper ?? null);

const READOUT_TONE = {
  ok: { icon: Check, className: "text-ink-2" },
  warning: { icon: TriangleAlert, className: "text-status-warning-ink" },
  error: { icon: CircleAlert, className: "text-status-danger" },
} as const;

/**
 * Labeled color input pairing a swatch picker with a free-text field.
 * The text field accepts hex or rgb()/rgba() and reports raw keystrokes via
 * `onChange` (so partial input isn't fought) while `onCommit` fires on blur so
 * callers can normalize to hex. The swatch always renders a valid `#rrggbb`.
 *
 * Web look editor (docs/web-look-editor/SPEC.md §4), additive: with `choices` the swatch opens a popover with a
 * Brand / Custom switch (Brand: "Your colours" and the palette; Custom: the picker and an eyedropper where the
 * browser has one) and, with `onUseDefault`, a quiet foot "Use the app's". `defaultLabel` is what an empty field
 * says ("App default"), its swatch hatched rather than painted with a colour that is not there. `readout` is the
 * contrast line under the field (an icon and words, never colour alone) and `error` the reason it is refused,
 * both linked to the input.
 */
export function ColorField({
  id,
  label,
  value,
  onChange,
  onCommit,
  placeholder,
  required,
  disabled,
  defaultLabel,
  choices,
  labels,
  onUseDefault,
  readout,
  error,
}: {
  id: string;
  label: string;
  /** The label ends in the red required star. */
  required?: boolean;
  value: string;
  onChange: (value: string) => void;
  onCommit: (value: string) => void;
  /** What an empty field stands for (a default colour): shown greyed and in the swatch. */
  placeholder?: string;
  disabled?: boolean;
  /** What an empty field says in words ("App default"); its swatch is hatched, never a made-up colour. */
  defaultLabel?: string;
  /** The colours the popover's Brand view offers: the screen's own ("Your colours") and the design's palette. */
  choices?: { yours: readonly ColorChoice[]; palette: readonly ColorChoice[] };
  labels?: ColorFieldLabels;
  /** The popover's foot: take the colour out, back to the app's. */
  onUseDefault?: () => void;
  readout?: ColorReadout | null;
  error?: string | null;
}) {
  const t = useTranslations("admin.branding");
  const empty = !value.trim();
  const hatched = empty && Boolean(defaultLabel) && !placeholder;
  const swatchValue = toColorInputValue(asColour(value || placeholder || ""));
  const noteId = `${id}-note`;
  const describedBy = error || readout ? noteId : undefined;
  const swatchName = t("colorPicker", { label });
  const field = (
    <div
      className={cn(
        "flex h-10 items-center gap-2 rounded-control border border-border-strong bg-card px-2 transition-colors focus-within:border-action focus-within:ring-[3px] focus-within:ring-ring-soft",
        error && "border-status-danger",
        disabled && "opacity-60",
      )}
    >
      {choices && labels ? (
        <ColorChoicePopover
          name={swatchName}
          value={swatchValue}
          hatched={hatched}
          disabled={disabled}
          choices={choices}
          labels={labels}
          onPick={(picked) => {
            onChange(picked);
            onCommit(picked);
          }}
          onChange={onChange}
          onUseDefault={onUseDefault}
        />
      ) : (
        <ColorSwatchPicker
          ariaLabel={swatchName}
          value={swatchValue}
          onChange={onChange}
          alpha={false}
          disabled={disabled}
          className="h-6 w-7 rounded border-0 shadow-none"
        />
      )}
      <input
        id={id}
        type="text"
        value={value ?? ""}
        spellCheck={false}
        autoComplete="off"
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        onChange={(e) => onChange(e.target.value)}
        onBlur={(e) => onCommit(e.target.value)}
        placeholder={defaultLabel ?? placeholder ?? DEFAULT_PRIMARY_COLOR}
        className="h-full w-full min-w-0 border-0 bg-transparent p-0 text-body text-foreground outline-none placeholder:text-ink-3"
      />
    </div>
  );
  return (
    <div className="space-y-2">
      <Label htmlFor={id} required={required}>{label}</Label>
      {field}
      {error || readout ? (
        <p id={noteId} className="flex items-start gap-1.5 text-caption">
          {error ? (
            <>
              <CircleAlert aria-hidden className="mt-px size-4 shrink-0 text-status-danger" />
              <span className="text-status-danger">{error}</span>
            </>
          ) : readout ? (
            <>
              {(() => {
                const { icon: Icon, className } = READOUT_TONE[readout.tone];
                return <Icon aria-hidden className={cn("mt-px size-4 shrink-0", className)} />;
              })()}
              <span className={READOUT_TONE[readout.tone].className}>{readout.text}</span>
            </>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

/** The swatch and its popover: Brand (the screen's colours and the palette) or Custom (the picker), and the foot. */
function ColorChoicePopover({
  name,
  value,
  hatched,
  disabled,
  choices,
  labels,
  onPick,
  onChange,
  onUseDefault,
}: {
  name: string;
  value: string;
  hatched: boolean;
  disabled?: boolean;
  choices: { yours: readonly ColorChoice[]; palette: readonly ColorChoice[] };
  labels: ColorFieldLabels;
  onPick: (value: string) => void;
  onChange: (value: string) => void;
  onUseDefault?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const EyeDropper = eyeDropperOf();
  const chip = (choice: ColorChoice) => {
    const hex = toColorInputValue(asColour(choice.value));
    return (
      <li key={`${choice.label}-${choice.value}`}>
        <Button
          type="button"
          variant={null}
          size={null}
          aria-label={`${choice.label} ${choice.value.replace(/^#/, "").toUpperCase()}`}
          title={choice.label}
          onClick={() => {
            onPick(choice.value);
            setOpen(false);
          }}
          className={cn(
            "size-8 rounded-full border border-border-strong outline-none transition-shadow hover:ring-2 hover:ring-ring-soft focus-visible:ring-[3px] focus-visible:ring-ring-soft",
            hex.toLowerCase() === value.toLowerCase() && "ring-2 ring-action ring-offset-2 ring-offset-card",
          )}
          style={{ backgroundColor: hex }}
        />
      </li>
    );
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>
        <Button
          type="button"
          variant={null}
          size={null}
          aria-label={name}
          title={name}
          className={cn(
            "relative h-6 w-7 shrink-0 overflow-hidden rounded border border-border-strong outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft",
            hatched && "bg-hatch",
          )}
          style={hatched ? undefined : { backgroundColor: value }}
        />
      </PopoverTrigger>
      <PopoverContent align="start" className="z-[100] w-[280px] rounded-card p-3 shadow-e2" onOpenAutoFocus={(event) => event.preventDefault()}>
        <Tabs defaultValue="brand" className="gap-3">
          <TabsList className="w-full">
            <TabsTrigger value="brand">{labels.brand}</TabsTrigger>
            <TabsTrigger value="custom">{labels.custom}</TabsTrigger>
          </TabsList>
          <TabsContent value="brand" className="space-y-3">
            {choices.yours.length > 0 ? (
              <div className="space-y-1.5">
                <p className="text-caption text-ink-3">{labels.yours}</p>
                <ul className="flex flex-wrap gap-2">{choices.yours.map(chip)}</ul>
              </div>
            ) : null}
            <div className="space-y-1.5">
              <p className="text-caption text-ink-3">{labels.palette}</p>
              <ul className="flex flex-wrap gap-2">{choices.palette.map(chip)}</ul>
            </div>
          </TabsContent>
          <TabsContent value="custom" className="space-y-2">
            <ColorPickerPanel value={value} onChange={onChange} alpha={false} />
            {EyeDropper ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  void new EyeDropper().open().then((picked) => onChange(picked.sRGBHex)).catch(() => undefined);
                }}
              >
                {labels.eyedropper}
              </Button>
            ) : null}
          </TabsContent>
        </Tabs>
        {onUseDefault ? (
          <div className="mt-3 border-t border-border pt-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                onUseDefault();
                setOpen(false);
              }}
            >
              {labels.useDefault}
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

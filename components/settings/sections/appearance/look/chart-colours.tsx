"use client";

import { useTranslations } from "next-intl";
import { ChartPie } from "@/components/icons/i/chart-pie";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { ColorField } from "@/components/common/color-field";
import { useSettingsContext } from "@/components/settings/settings-context";
import type { Settings } from "@/components/settings/types";
import { chartPaletteWarnings, normalizeColorToHex } from "@/lib/branding/appearance-colors";
import { surfaceColour } from "@/lib/branding/look";
import {
  CHART_COLOR_KEYS,
  DEFAULT_ACCENT_COLOR,
  DEFAULT_CHART_COLORS,
  DEFAULT_PRIMARY_COLOR,
  DEFAULT_SECONDARY_COLOR,
} from "@/config/branding.config";

/** A colour field's value read as a colour, or the fallback while it is half typed. */
const shown = (value: string | undefined, fallback: string) => normalizeColorToHex(value) ?? fallback;

/** The preview donut's made-up shares, largest first, the last the grey "Other". */
const PREVIEW_SHARES = [26, 19, 15, 12, 10, 9, 9] as const;
/** The seam between the preview's slices, in hundredths of the ring. */
const PREVIEW_SEAM = 0.8;

/**
 * The charts' colours: the first series is the accent (the back office's one action colour); the next five are these fields,
 * the old secondary and accent colours first, then three of the business's own, each empty until picked (the default
 * then). A disclosure, closed until asked for. The preview is a donut drawn as the dashboard draws one, the grey "Other"
 * last, and under it what would make such a chart hard to read: two series nearly alike, or one that fades into a light or
 * dark card.
 */
export function ChartColours({ appearance }: { appearance: Settings["appearance"] | undefined }) {
  const t = useTranslations("admin.branding.look");
  const tOld = useTranslations("admin.branding");
  const { updateNestedField } = useSettingsContext();
  const first = shown(surfaceColour(appearance, "staff", false), DEFAULT_PRIMARY_COLOR);
  const keys = ["secondaryColor", "accentColor", ...CHART_COLOR_KEYS] as const;
  const defaults: Record<(typeof keys)[number], string> = { secondaryColor: DEFAULT_SECONDARY_COLOR, accentColor: DEFAULT_ACCENT_COLOR, ...DEFAULT_CHART_COLORS };
  const names = [t("chart.series1"), ...keys.map((_, index) => t("chart.colour", { number: index + 2 }))];
  const slices = [first, ...keys.map((key) => shown(appearance?.[key], defaults[key]))];
  const changed = CHART_COLOR_KEYS.some((key) => Boolean(appearance?.[key]));
  const warnings = chartPaletteWarnings(slices);
  const messages = [
    ...warnings.close.map(([a, b]) => tOld("chartClose", { a: names[a]!, b: names[b]! })),
    ...warnings.faint.map(({ index, theme }) => (theme === "dark" ? tOld("chartFaintDark", { name: names[index]! }) : tOld("chartFaintLight", { name: names[index]! }))),
  ];
  const starts = PREVIEW_SHARES.map((_, index) => PREVIEW_SHARES.slice(0, index).reduce((sum, share) => sum + share, 0));
  return (
    <Accordion type="single" collapsible className="rounded-control border border-border" data-testid="chart-colors">
      <AccordionItem value="chart" className="border-b-0">
        <AccordionTrigger className="px-4 py-3">
          <span className="flex items-center gap-2">
            <ChartPie aria-hidden className="size-4 text-action-ink" />
            {t("chart.title")}
          </span>
        </AccordionTrigger>
        <AccordionContent className="px-4 pb-4">
          <div className="space-y-6 p-1">
            <p className="text-small text-ink-2">{t("chart.subtitle")}</p>
            <div className="grid gap-4 md:grid-cols-2">
              {keys.map((key, index) => (
                <ColorField
                  key={key}
                  id={`appearance-${key}`}
                  label={names[index + 1]!}
                  value={appearance?.[key] ?? ""}
                  placeholder={defaults[key]}
                  onChange={(value) => updateNestedField(`appearance.${key}`, value)}
                  onCommit={(value) => updateNestedField(`appearance.${key}`, normalizeColorToHex(value) ?? value)}
                />
              ))}
            </div>
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-small font-medium">{tOld("chartPreview")}</p>
                <Button type="button" variant="outline" size="sm" className="gap-1.5" disabled={!changed} onClick={() => CHART_COLOR_KEYS.forEach((key) => updateNestedField(`appearance.${key}`, ""))}>
                  <RotateCcw aria-hidden className="h-3.5 w-3.5" />
                  {tOld("chartReset")}
                </Button>
              </div>
              <div className="flex flex-col items-center gap-5 sm:flex-row">
                <svg viewBox="0 0 42 42" className="size-32 shrink-0 -rotate-90" aria-hidden data-testid="chart-colors-donut">
                  {PREVIEW_SHARES.map((share, index) => (
                    <circle
                      key={index}
                      cx="21"
                      cy="21"
                      r="15.9"
                      fill="none"
                      pathLength={100}
                      strokeWidth="6"
                      strokeDasharray={`${share - PREVIEW_SEAM} ${100 - share + PREVIEW_SEAM}`}
                      strokeDashoffset={-starts[index]!}
                      className={index < slices.length ? undefined : "stroke-muted-foreground/60"}
                      style={index < slices.length ? { stroke: slices[index] } : undefined}
                    />
                  ))}
                </svg>
                <ul className="grid w-full grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
                  {slices.map((color, index) => (
                    <li key={index} className="flex min-w-0 items-center gap-2">
                      <span className="size-3 shrink-0 rounded-[3px]" style={{ backgroundColor: color }} aria-hidden />
                      <span className="truncate" title={names[index]}>{names[index]}</span>
                    </li>
                  ))}
                  <li className="flex min-w-0 items-center gap-2">
                    <span className="size-3 shrink-0 rounded-[3px] bg-muted-foreground/60" aria-hidden />
                    <span className="truncate text-muted-foreground">{tOld("chartOther")}</span>
                  </li>
                </ul>
              </div>
              {messages.length > 0 && (
                <ul className="space-y-1.5 rounded-md border border-status-warning-line bg-status-warning-soft p-3 text-sm text-status-warning-ink" data-testid="chart-colors-warnings">
                  {messages.map((message) => (
                    <li key={message} className="flex items-start gap-2">
                      <TriangleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{message}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}

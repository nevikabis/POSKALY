"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Info } from "@/components/icons/i/info";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { IconButton } from "@/components/ui/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/**
 * The ⓘ of a stat cell (B5): what a figure means, kept out of the cell so the strip stays one line of figures. It opens
 * on a click or tap and on Enter, so a phone and a keyboard reach it as a pointer does.
 */
export function StatHelp({ label, children }: { label: string; children: ReactNode }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const name = tSafe("ui.statStrip.about", "About {label}", { label });
  return (
    <Popover>
      <PopoverTrigger asChild>
        <IconButton label={name} size="sm" tooltip={false} className="relative -my-1 size-6 shrink-0 text-ink-3 [@media(pointer:coarse)]:size-11">
          <Info className="size-3.5" aria-hidden />
        </IconButton>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 text-small text-ink-2">
        {children}
      </PopoverContent>
    </Popover>
  );
}

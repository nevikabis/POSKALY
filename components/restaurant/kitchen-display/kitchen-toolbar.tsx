"use client";

import type { ReactNode } from "react";
import { Bell } from "@/components/icons/i/bell";
import { BellOff } from "@/components/icons/i/bell-off";
import { BellRing } from "@/components/icons/i/bell-ring";
import { Ellipsis } from "@/components/icons/i/ellipsis";
import { History } from "@/components/icons/i/history";
import { LayoutList } from "@/components/icons/i/layout-list";
import { Maximize } from "@/components/icons/i/maximize";
import { Minimize } from "@/components/icons/i/minimize";
import { Rows3 } from "@/components/icons/i/rows-3";
import { Volume2 } from "@/components/icons/i/volume-2";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { Density } from "./use-board-prefs";

/** Every control of the bar is a 44 px target: a cook reaches it with a glove. */
const TOUCH = "size-11";
const ITEM = "h-12 gap-3 text-title-3";

/**
 * POS-032: the end of the kitchen display's one bar. POS-143: in the order of use: whether the screen is live, Recall and
 * the sound stay in view; what is set once (the cards' size, full screen, the notifications) is behind one "More" menu; pairing a
 * screen, for a manager, stands beside it. The state is the board's; this draws it.
 */
export function KitchenToolbar({
  live,
  hydrated,
  sound,
  soundLocked,
  onSound,
  onUnlockSound,
  notices,
  noticesOffered,
  onNotices,
  density,
  onDensity,
  fullscreen,
  onFullscreen,
  onRecall,
  extraActions,
}: {
  live: boolean;
  hydrated: boolean;
  sound: boolean;
  /** The browser keeps the page silent until a tap. */
  soundLocked: boolean;
  onSound: () => void;
  onUnlockSound: () => void;
  notices: boolean;
  noticesOffered: boolean;
  onNotices: () => void;
  density: Density;
  onDensity: (density: Density) => void;
  fullscreen: boolean;
  onFullscreen: () => void;
  onRecall: () => void;
  /** RST13 (RG-11, D-371): the back office's "Pair a screen", for a manager; none on a paired screen. */
  extraActions?: ReactNode;
}) {
  const t = useTranslations("restaurant.kitchen");
  const large = density === "large";
  return (
    <div className="flex shrink-0 items-center gap-1" role="toolbar" aria-label={t("title")} data-kitchen-toolbar="">
      <span role="status" className="inline-flex shrink-0 items-center gap-1.5 px-2 text-small text-ink-2" data-kitchen-live={live ? "on" : "off"}>
        <span className={cn("size-2 rounded-full", live ? "bg-status-success" : "border-2 border-ink-3")} aria-hidden />
        <span className="max-sm:sr-only">{live ? t("live") : t("connecting")}</span>
      </span>
      {/* CG-36 (D-467): the browser keeps the page silent until a tap; this is that tap. */}
      {hydrated && sound && soundLocked ? (
        <Button type="button" variant="secondary" className="h-11 px-4 text-title-3 max-sm:size-11 max-sm:px-0" onClick={onUnlockSound} title={t("alerts.soundLockedHint")} data-kitchen-sound-enable="">
          <Volume2 className="size-5" aria-hidden />
          <span className="max-sm:sr-only">{t("alerts.turnSoundOn")}</span>
        </Button>
      ) : null}
      <Button type="button" variant="quiet" className="h-11 px-3 text-title-3 max-sm:size-11 max-sm:px-0" onClick={onRecall} data-kitchen-recall-open="">
        <History className="size-5" aria-hidden />
        <span className="max-sm:sr-only">{t("recall.open")}</span>
      </Button>
      <Button type="button" variant="quiet" size="icon-lg" className={TOUCH} aria-label={sound ? t("sound.on") : t("sound.off")} title={sound ? t("sound.on") : t("sound.off")} onClick={onSound} aria-pressed={sound} data-kitchen-sound={sound ? "on" : "off"}>
        {sound ? <Bell className="size-5" aria-hidden /> : <BellOff className="size-5" aria-hidden />}
      </Button>
      {/* Not modal: a dialog opened from an item would leave the page's pointer events locked. */}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="quiet" size="icon-lg" className={TOUCH} aria-label={t("moreActions")} title={t("moreActions")} data-kitchen-menu="">
            <Ellipsis className="size-5" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-64">
          <DropdownMenuItem className={ITEM} onSelect={() => onDensity(large ? "compact" : "large")} data-kitchen-density-toggle={density}>
            {large ? <Rows3 aria-hidden /> : <LayoutList aria-hidden />}
            {large ? t("cards.compact") : t("cards.large")}
          </DropdownMenuItem>
          <DropdownMenuItem className={ITEM} onSelect={onFullscreen} data-kitchen-fullscreen={fullscreen ? "on" : "off"}>
            {fullscreen ? <Minimize aria-hidden /> : <Maximize aria-hidden />}
            {fullscreen ? t("exitFullscreen") : t("fullscreen")}
          </DropdownMenuItem>
          {noticesOffered ? (
            <DropdownMenuItem className={cn(ITEM, "h-auto min-h-12")} onSelect={onNotices} data-kitchen-notices={notices ? "on" : "off"}>
              <BellRing aria-hidden />
              {notices ? t("alerts.noticesOn") : t("alerts.noticesOff")}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {extraActions}
    </div>
  );
}

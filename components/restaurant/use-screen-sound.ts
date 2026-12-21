"use client";

import { useEffect, useSyncExternalStore } from "react";
import { prepareScreenSound, screenSoundState, subscribeScreenSound, unlockScreenSound, type ScreenSoundState } from "@/lib/restaurant/screen-sounds";

const LOCKED = (): ScreenSoundState => "locked";

/**
 * CG-36 (D-467): a restaurant screen's sound (the kitchen display, the customers' order board) while the screen wants
 * it: the audio context is made, and the first tap or key anywhere on the page starts it, as the browser requires.
 * Answers where sound stands: `locked` until a person has touched the page, `on` after, `unsupported` without Web
 * Audio.
 */
export function useScreenSound(wanted: boolean): ScreenSoundState {
  const state = useSyncExternalStore(subscribeScreenSound, screenSoundState, LOCKED);
  useEffect(() => {
    if (!wanted) return;
    prepareScreenSound();
    const stop = () => {
      document.removeEventListener("pointerdown", enable);
      document.removeEventListener("keydown", enable);
    };
    const enable = () => {
      void unlockScreenSound().then((on) => {
        if (on) stop();
      });
    };
    document.addEventListener("pointerdown", enable);
    document.addEventListener("keydown", enable);
    return stop;
  }, [wanted]);
  return state;
}

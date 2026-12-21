"use client";

import { useTranslations } from "next-intl";

/** The name of a dialog's X button (`common.close`), in the page's language; English where no catalogue is provided (a kit test). */
export function useCloseLabel(): string {
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- the hook runs on every render: it only throws, the same way each time, when no provider is mounted.
    return useTranslations()("common.close");
  } catch {
    return "Close";
  }
}

"use client";

import * as React from "react";

/**
 * Whether the shop whose pages these are is white-labelled (`whiteLabelStatus` in packages/platform): the business layout
 * resolves it once per request and wraps every page of the business, so each PublicPage follows the one rule and no page
 * passes it by hand. Outside a provider the mark shows.
 *
 * Its own small module, not part of public-page.tsx: the business layout imports it, so it is in the first load of every
 * business route (the till included); public-page.tsx with its icons and cards is not.
 */
const WhiteLabelContext = React.createContext(false);

export function PublicWhiteLabelProvider({ on, children }: { on: boolean; children: React.ReactNode }) {
  return <WhiteLabelContext.Provider value={on}>{children}</WhiteLabelContext.Provider>;
}

export function usePublicWhiteLabel(): boolean {
  return React.useContext(WhiteLabelContext);
}

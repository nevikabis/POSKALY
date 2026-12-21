"use client";

import type { MouseEvent } from "react";

/**
 * D-472: the not-found page's quiet "Go back": the browser's previous page when this tab has one, else
 * `fallbackHref` (the page's home). A link, so it works before the page's scripts have run (to the
 * fallback) and its words are the server's: nothing appears or moves once the page hydrates. A click with a
 * modifier key keeps the browser's own meaning (a new tab of the fallback).
 *
 * Next sends a not-found page's scripts with every page under it, so this file imports nothing: its look is
 * the kit's ghost button, worked out on the server (NotFoundView) and handed over as `className`.
 */
export function HistoryBackLink({ label, fallbackHref, className }: { label: string; fallbackHref: string; className?: string }) {
  const goBack = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (window.history.length <= 1) return;
    event.preventDefault();
    window.history.back();
  };
  return (
    <a href={fallbackHref} onClick={goBack} className={className} data-slot="button" data-variant="ghost" data-size="default" data-not-found-back="">
      {label}
    </a>
  );
}

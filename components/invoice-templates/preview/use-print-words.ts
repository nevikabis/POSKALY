"use client";

/**
 * A template language's print words on the client (D-P13): seeded by the
 * page that drew the screen (the words of the design's own language), and
 * fetched once per other language from `GET /api/invoice-templates/words`
 * when the designer switches. Kept for the page's life; a failed read is not
 * remembered, so a later switch tries again. GET only.
 */
import { useEffect, useState } from "react";
import type { TemplateLocale } from "@/lib/invoice-templates/types";
import type { PrintWords } from "@/lib/invoice-templates/words";

const cache = new Map<TemplateLocale, PrintWords>();
const pending = new Map<TemplateLocale, Promise<PrintWords>>();

/** Words a server page already holds, so the first draw needs no request. */
export function seedPrintWords(words: PrintWords | null | undefined): void {
  if (words) cache.set(words.locale, words);
}

export function cachedPrintWords(locale: TemplateLocale): PrintWords | null {
  return cache.get(locale) ?? null;
}

export function fetchPrintWords(locale: TemplateLocale): Promise<PrintWords> {
  const known = cache.get(locale);
  if (known) return Promise.resolve(known);
  let request = pending.get(locale);
  if (!request) {
    request = fetch(`/api/invoice-templates/words?locale=${encodeURIComponent(locale)}`, {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    })
      .then(async (response) => {
        const body = (await response.json().catch(() => null)) as { success?: boolean; data?: PrintWords } | null;
        if (!response.ok || !body?.success || !body.data) throw new Error(`words ${locale}: ${response.status}`);
        cache.set(locale, body.data);
        return body.data;
      })
      .finally(() => pending.delete(locale));
    pending.set(locale, request);
  }
  return request;
}

/** The words of `locale`, or null while they load (`failed` once a read did not work). */
export function usePrintWords(locale: TemplateLocale, initial?: PrintWords | null): { words: PrintWords | null; failed: boolean } {
  if (initial) seedPrintWords(initial);
  const [state, setState] = useState<{ locale: TemplateLocale; words: PrintWords | null; failed: boolean }>(() => ({
    locale,
    words: cachedPrintWords(locale),
    failed: false,
  }));
  if (state.locale !== locale) setState({ locale, words: cachedPrintWords(locale), failed: false });

  useEffect(() => {
    if (cachedPrintWords(locale)) return;
    let live = true;
    fetchPrintWords(locale).then(
      (words) => live && setState({ locale, words, failed: false }),
      () => live && setState({ locale, words: null, failed: true }),
    );
    return () => {
      live = false;
    };
  }, [locale]);

  const words = state.locale === locale ? (state.words ?? cachedPrintWords(locale)) : cachedPrintWords(locale);
  return { words, failed: state.locale === locale && state.failed };
}

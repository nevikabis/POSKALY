/**
 * Where the template screens link (D-P08): the list under Settings, and the
 * editor and preview outside the settings layout. Locale-less: `Link` and
 * `useRouter` add the language. posify has one owner, so this replaces
 * main-app's scope switch (template-scope.tsx).
 */
import type { TemplateCategory } from "@/lib/invoice-templates/types";

const EDITOR_BASE = "/invoice-templates";

export const templateHref = {
  list: (category?: TemplateCategory) => `/settings/invoices${category ? `?category=${category}` : ""}`,
  edit: (id: string) => `${EDITOR_BASE}/${id}/edit`,
  preview: (id: string) => `${EDITOR_BASE}/preview?id=${encodeURIComponent(id)}`,
  /** A built-in preset's preview, in a language. */
  previewPreset: (preset: string, lang: string) => `${EDITOR_BASE}/preview?${new URLSearchParams({ preset, lang }).toString()}`,
  /** An unsaved draft: blank, or from a preset in a language. */
  create: (category: TemplateCategory, options: { preset?: string; lang?: string } = {}) => {
    const params = new URLSearchParams({ category });
    if (options.preset) params.set("preset", options.preset);
    if (options.lang) params.set("lang", options.lang);
    return `${EDITOR_BASE}/new?${params.toString()}`;
  },
};

/** The manage routes (§4.9). */
export const TEMPLATES_ENDPOINT = "/api/invoice-templates";

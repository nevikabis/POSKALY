import "server-only";

import { getTranslations } from "next-intl/server";
import type { TemplateEditorSource } from "@/components/invoice-templates/editor/template-editor-screen";
import type { PreviewSource } from "@/components/invoice-templates/preview/template-preview-screen";
import { NotFoundError } from "@/lib/api/errors";
import { freeTemplateName, templateNameKey } from "./draft-name";
import { resolveTemplateLocale } from "./locale";
import { blankDesign, buildPresetDesign, isPresetKey, TEMPLATE_PRESETS, type PresetOptions } from "./presets";
import { businessPresetOptions } from "./receipt-table-row";
import { getTemplate, listTemplates } from "./service";
import { isTemplateCategory } from "./types";
import type { PrintWords } from "./words";
import { printWords } from "./words-server";

/**
 * What the template pages read from their query (main-app's editor-pages.ts,
 * without owners). The pages only add their own guard.
 */

type Search = { [key: string]: string | string[] | undefined };

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
const MAX_SAMPLE_ITEMS = 200;

/** A template's language from `?lang=`, else the dashboard's (D-P09). */
export function draftLanguage(search: Search, locale: string) {
  const lang = one(search.lang);
  return resolveTemplateLocale(lang ?? locale);
}

/**
 * The preview's query: `?id=` a saved template, or `?preset=&lang=` a
 * built-in preset; `?items=` the sample sale's length (1–200, default 3);
 * `?sale=` a real sale by number or id, read later on the client. Null for an
 * `id` that doesn't exist (the page's 404). Also the words of the design's
 * language, so the screen's first draw needs no request, and what the
 * business's presets are built for (a restaurant's receipts carry the table's row).
 */
export async function previewPageSource({
  locale,
  search,
}: {
  locale: string;
  search: Search;
}): Promise<{ source: PreviewSource; items: number; sale: string | null; words: PrintWords; presetOptions: PresetOptions } | null> {
  const items = Math.min(MAX_SAMPLE_ITEMS, Math.max(1, Math.round(Number(one(search.items)) || 3)));
  const sale = one(search.sale)?.trim() || null;
  const id = one(search.id);
  const presetOptions = await businessPresetOptions();

  if (id) {
    try {
      const template = await getTemplate(id);
      return {
        items,
        sale,
        presetOptions,
        words: printWords(template.locale),
        source: {
          kind: "template",
          id: template.id,
          name: template.name,
          category: template.category,
          design: { locale: template.locale, canvas: template.canvas, format: template.format, elements: template.elements },
        },
      };
    } catch (error) {
      if (error instanceof NotFoundError) return null;
      throw error;
    }
  }
  const preset = one(search.preset);
  const lang = draftLanguage(search, locale);
  return {
    items,
    sale,
    presetOptions,
    words: printWords(lang),
    source: { kind: "preset", preset: isPresetKey(preset) ? preset : "standard-receipt", lang },
  };
}

/** What the editor page hands the editor: the source, its words, what its preset is built for, and the category's other names. */
export interface EditorPageSource {
  source: TemplateEditorSource;
  words: PrintWords;
  /** What the business's presets are built for: Reset's "Restore preset layout" builds the preset with them. */
  presetOptions: PresetOptions;
  /** The names the category's other templates have (a rename to one is refused inline). */
  takenNames: string[];
}

/**
 * A new template as an unsaved draft (main-app §4.10): `?category=` receipt |
 * invoice, `?preset=` a built-in preset of that category (otherwise a blank
 * canvas on the category's default size), `?lang=` the language its text is
 * made in (the dashboard's by default). Null for a missing or unknown category
 * (the page's 404). Nothing is created until the draft's first Save; the
 * suggested name is the first one the category doesn't have, in the draft's
 * language.
 *
 * i18n-prefix: invoiceTemplates.presets.
 */
export async function draftEditorSource({
  locale,
  search,
}: {
  locale: string;
  search: Search;
}): Promise<EditorPageSource | null> {
  const category = one(search.category);
  if (!isTemplateCategory(category)) return null;
  const language = draftLanguage(search, locale);
  const asked = one(search.preset);
  // A preset of another category is ignored: the draft is a blank canvas.
  const presetKey = isPresetKey(asked) && TEMPLATE_PRESETS[asked].category === category ? asked : undefined;
  const words = printWords(language);
  const presetOptions = await businessPresetOptions();

  const t = await getTranslations({ locale: language, namespace: "invoiceTemplates" });
  const existing = await listTemplates({ category });
  const taken = new Set(existing.map((template) => templateNameKey(template.name)));
  const base = presetKey ? t(`presets.${presetKey}`) : t("draft.blankName");

  return {
    words,
    presetOptions,
    takenNames: existing.map((template) => template.name),
    source: {
      kind: "draft",
      category,
      ...(presetKey ? { presetKey } : {}),
      design: presetKey ? buildPresetDesign(presetKey, words, presetOptions) : blankDesign(category, language),
      suggestedName: freeTemplateName(base, (name) => taken.has(templateNameKey(name))),
    },
  };
}

/** A saved template for the editor, with its language's words; null for an id that doesn't exist. */
export async function savedEditorSource(id: string): Promise<EditorPageSource | null> {
  try {
    const template = await getTemplate(id);
    const others = await listTemplates({ category: template.category });
    return {
      source: { kind: "saved", template },
      words: printWords(template.locale),
      presetOptions: await businessPresetOptions(),
      takenNames: others.filter((other) => other.id !== template.id).map((other) => other.name),
    };
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    throw error;
  }
}

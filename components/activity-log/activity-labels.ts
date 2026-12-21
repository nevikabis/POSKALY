"use client";

import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  ACTION_LABELS_EN,
  RESOURCE_LABELS_EN,
  ROLE_LABELS_EN,
  actionLabelKey,
  labelFor,
  resourceLabelKey,
  roleLabelKey,
} from "@/lib/activity-log/labels";
import { fieldFallback, fieldLabelKey, fieldPathLabel } from "@/lib/activity-log/field-labels";
import {
  formatSummaryValues,
  summaryMessageKey,
  type SummaryValues,
} from "@/lib/activity-log/summary";

/** What a row's "What happened" line is made from. */
export interface SummarySource {
  action: string;
  resource: string;
  resourceName?: string;
  summary?: string;
  summaryKey?: string;
  summaryValues?: SummaryValues;
  fields?: string[];
}

/**
 * The line to show, and — when that line is not the recorded English sentence —
 * the sentence as recorded, which may hold an amount or a reason the line does not.
 */
export interface SummaryText {
  text: string;
  recorded?: string;
}

type FillTranslator = (key: string, values?: Record<string, string | number>) => string;

/**
 * The Activity Log's stored values in the viewer's language. Each resolves
 * through a locale message, then its English words, and falls back to a
 * humanized form of the value, so one nobody has written words for yet still
 * reads as words.
 */
export function useActivityLabels() {
  const t = useTranslations();
  const locale = useLocale();
  return useMemo(() => {
    const fill = t as unknown as FillTranslator;
    const action = (value: string) =>
      labelFor(t, actionLabelKey(value), value, ACTION_LABELS_EN[value]);
    const resource = (value: string) =>
      labelFor(t, resourceLabelKey(value), value, RESOURCE_LABELS_EN[value]);
    const english = locale === "en" || locale.startsWith("en-");

    return {
      action,
      resource,
      role: (role: string) => labelFor(t, roleLabelKey(role), role, ROLE_LABELS_EN[role]),
      /** A change's dotted path, each segment in words: "Address › City". */
      field: (path: string) =>
        fieldPathLabel(path, (field) => labelFor(t, fieldLabelKey(field), field, fieldFallback(field))),
      /**
       * "What happened" in the viewer's language: the row's own message when its
       * writer named one; else, in English, the recorded sentence; else a line
       * made of the record type, its name and the action, with the English
       * sentence kept as recorded.
       */
      summary: (row: SummarySource): SummaryText => {
        if (row.summaryKey) {
          const key = summaryMessageKey(row.summaryKey);
          if (t.has(key)) {
            try {
              return { text: fill(key, formatSummaryValues(row.summaryValues)) };
            } catch {
              // A message its values do not fit reads as the rows without one.
            }
          }
        }
        const recorded = row.summary || row.fields?.join(", ") || "";
        if (english) return { text: recorded || "—" };

        const values = { resource: resource(row.resource), action: action(row.action) };
        const text = row.resourceName
          ? t.has("activityLog.sentence")
            ? fill("activityLog.sentence", { ...values, name: row.resourceName })
            : `${values.resource} ${row.resourceName}: ${values.action}`
          : t.has("activityLog.sentenceNoName")
            ? fill("activityLog.sentenceNoName", values)
            : `${values.resource}: ${values.action}`;
        return { text, recorded: row.summary || undefined };
      },
    };
  }, [locale, t]);
}

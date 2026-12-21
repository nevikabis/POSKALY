"use client";

/**
 * The blocks with a handful of settings (main-app §5.7): Notes and Line.
 * posify has no COD badge. Notes print the sale's note, the receipt's header
 * or footer lines (Settings → Receipt, or the branch's own), or fixed text;
 * there is no internal note.
 *
 * i18n-prefix: invoiceTemplates.editor.props.config.notes.sources.
 */
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { withLineOrientation } from "@/lib/invoice-templates/editor/block-config";
import type { NotesConfig as NotesSettings, TemplateElementOf } from "@/lib/invoice-templates/types";

type NotesSource = NotesSettings["source"];
import { ChoiceSelect, Field, Segmented } from "../panel-fields";
import { ConfigSection, useConfigEdit } from "./config-section";

const NOTES_SOURCES = ["saleNote", "header", "footer", "fixed"] as const satisfies readonly NotesSource[];

export function NotesConfig({ element }: { element: TemplateElementOf<"notes"> }) {
  const t = useTranslations("invoiceTemplates.editor.props.config.notes");
  const { set } = useConfigEdit<"notes">(element);
  const { source, text, title } = element.config;
  return (
    <ConfigSection element={element}>
      <Field label={t("source")}>
        {(id) => (
          <ChoiceSelect
            id={id}
            field="config.source"
            value={source}
            options={NOTES_SOURCES.map((value) => ({ value, label: t(`sources.${value}`) }))}
            onChange={(next) => set({ source: next })}
          />
        )}
      </Field>
      {(source === "header" || source === "footer") && <p className="text-xs text-muted-foreground">{t("sourcesHint")}</p>}
      {source === "fixed" && (
        <Field label={t("text")}>
          {(id) => (
            <Textarea
              id={id}
              data-field="config.text"
              className="min-h-16 text-sm"
              maxLength={2000}
              value={text ?? ""}
              onChange={(event) => set({ text: event.target.value }, "text")}
            />
          )}
        </Field>
      )}
      <Field label={t("title")}>
        {(id) => (
          <Input
            id={id}
            data-field="config.title"
            className="h-8"
            maxLength={80}
            placeholder={t("titlePlaceholder")}
            value={title}
            onChange={(event) => set({ title: event.target.value }, "title")}
          />
        )}
      </Field>
    </ConfigSection>
  );
}

export function LineConfig({ element }: { element: TemplateElementOf<"line"> }) {
  const t = useTranslations("invoiceTemplates.editor.props.config.line");
  const { edit } = useConfigEdit<"line">(element);
  return (
    <ConfigSection element={element} hint={t("hint")}>
      <div className="space-y-1">
        <p className="text-xs text-muted-foreground">{t("orientation")}</p>
        <Segmented
          label={t("orientation")}
          field="config.orientation"
          value={element.config.orientation}
          options={(["horizontal", "vertical"] as const).map((value) => ({ value, label: t(value) }))}
          onChange={(orientation) => edit((each) => withLineOrientation(each, orientation))}
        />
        <p className="text-xs text-muted-foreground">{t("turnsBox")}</p>
      </div>
    </ConfigSection>
  );
}

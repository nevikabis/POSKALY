"use client";

/**
 * The data-field picker (main-app §5.6 Content): a searchable list of the
 * fields valid for this template's category and scope (lib/invoice-templates/
 * editor/field-picker.ts), grouped by prefix ("Customer · Phone") and matched
 * by label, group and key. A bound field the category never has data for is
 * kept at the end, marked, so it can be seen and changed. Labels are in the
 * viewer's language, from the same keys the print words read
 * (`invoiceTemplates.print.fields.*`).
 *
 * i18n-prefix: invoiceTemplates.print.fields.
 * i18n-prefix: invoiceTemplates.editor.props.content.groups.
 */
import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { pickerFields, type PickerScope } from "@/lib/invoice-templates/editor/field-picker";
import type { TemplateCategory } from "@/lib/invoice-templates/types";

export interface FieldPickerProps {
  id: string;
  value: string | undefined;
  onChange: (key: string) => void;
  category: TemplateCategory;
  scope: PickerScope;
  disabled?: boolean;
}

export function FieldPicker({ id, value, onChange, category, scope, disabled }: FieldPickerProps) {
  const t = useTranslations("invoiceTemplates.editor.props.content");
  const tFields = useTranslations("invoiceTemplates.print.fields");
  const options = useMemo(
    () =>
      pickerFields({ category, scope, keep: value }).map((field) => {
        const group = t(`groups.${field.group}`);
        const label = tFields(field.key);
        const flags = [field.image ? t("imageTag") : null, field.available ? null : t("notHereTag")].filter(Boolean);
        return {
          value: field.key,
          label: `${group} · ${label}${flags.length ? ` (${flags.join(", ")})` : ""}`,
          keywords: `${group} ${label} ${field.key}`,
        };
      }),
    [category, scope, value, t, tFields],
  );

  return (
    <SearchableSelect
      id={id}
      options={options}
      value={value}
      onValueChange={onChange}
      placeholder={t("pickerPlaceholder")}
      searchPlaceholder={t("pickerSearch")}
      emptyText={t("pickerEmpty")}
      disabled={disabled}
      className="h-8 text-xs"
      contentClassName="z-[100]"
      // The panel is a drawer (a dialog) below 1280 px: a modal list keeps its own scroll there.
      modal
    />
  );
}

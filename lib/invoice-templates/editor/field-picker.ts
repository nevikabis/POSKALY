/**
 * What the property panel's field picker offers (main-app §5.6 Content,
 * §4.7.2): the registry filtered by the template's category and by scope.
 *
 * - **value** scope: the single-value fields any text-like element can print,
 *   only those valid in the template's category. Picture fields (the store
 *   logo) are left out: a text element would print the picture's address,
 *   not the picture (the Image block shows the logo).
 * - **item** scope: the per-line columns of a product table or product rows.
 *   They are never offered as a single value: a line has no meaning outside a
 *   repeating block.
 *
 * A field already bound but not valid in this category stays visible to the
 * element that has it (flagged), so a design that carries one can see it and
 * change it rather than meeting a blank picker; the Review tab warns too. A
 * picture field already bound stays the same way, marked.
 *
 * posify: the sale's own facts (tenders, till, what was paid) are the receipt's
 * and the invoice's, a quotation's (`quote.*`) the quotation's; the rest are
 * valid everywhere (fields.ts). Labels are the caller's (the
 * viewer's language, from `invoiceTemplates.print.fields.*`, D-P13); main-app's
 * vendor rule (no internal fields) has no counterpart.
 *
 * Pure and client-safe.
 */
import type { FieldKey, ItemFieldKey } from "../field-keys";
import {
  FIELDS,
  ITEM_FIELDS,
  fieldsForCategory,
  getField,
  isFieldAvailable,
  type FieldDefinition,
  type FieldGroup,
  type FieldValueType,
} from "../fields";
import type { TemplateCategory } from "../types";

export type PickerScope = "value" | "item";

/** Registry order of the groups, as the picker lists them. */
export const FIELD_GROUP_ORDER: readonly FieldGroup[] = ["sale", "quote", "customer", "money", "items", "store", "branch", "page"];

/** Pseudo-group of the item columns. */
export const ITEM_GROUP = "item" as const;
export type PickerGroup = FieldGroup | typeof ITEM_GROUP;

export interface PickerField<K extends string = string> {
  key: K;
  group: PickerGroup;
  valueType: FieldValueType;
  /** False for a bound field that this category never has data for. */
  available: boolean;
  /** A picture field (only ever listed when already bound): as text it prints the picture's address. */
  image: boolean;
}

const isImage = (definition: { valueType: FieldValueType }) => definition.valueType === "image";

function toPicker(definition: FieldDefinition, available: boolean): PickerField<FieldKey> {
  return { key: definition.key, group: definition.group, valueType: definition.valueType, available, image: isImage(definition) };
}

/**
 * The fields to offer. `keep` names a field that must stay in the list even
 * when this category has no data for it (the one the element is bound to).
 */
export function pickerFields(options: { category: TemplateCategory; scope: PickerScope; keep?: string | null }): PickerField[] {
  const { category, scope, keep } = options;
  if (scope === "item") {
    return ITEM_FIELDS.map((definition) => ({
      key: definition.key as ItemFieldKey,
      group: ITEM_GROUP,
      valueType: definition.valueType,
      available: true,
      image: isImage(definition),
    }));
  }
  const offered = fieldsForCategory(category)
    .filter((definition) => !isImage(definition))
    .map((definition) => toPicker(definition, true));
  const kept = keep && !offered.some((field) => field.key === keep) ? FIELDS.find((definition) => definition.key === keep) : undefined;
  return kept ? [...offered, toPicker(kept, isFieldAvailable(kept.key, category))] : offered;
}

/** Whether a bound field has data in this category (the Review tab uses the same rule). */
export function fieldUsableIn(key: FieldKey, category: TemplateCategory): boolean {
  return isFieldAvailable(key, category);
}

/** The group a key sits in, for labelling. */
export function groupOf(key: FieldKey): FieldGroup {
  return getField(key).group;
}

/** A sensible first field when an element is switched to "Data field". */
export function defaultBoundField(category: TemplateCategory): FieldKey {
  const offered = fieldsForCategory(category);
  return (["sale.number", "quote.number"] as const).find((key) => offered.some((field) => field.key === key)) ?? offered[0]!.key;
}

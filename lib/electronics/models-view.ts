import { specValuesProblems, type SpecFieldKind, type SpecValue } from "@/lib/specifications/spec-rules";

/**
 * BT T2 Electronics (D-770): what the models and specification screens read and send, and the pure steps between: a
 * model's draft and its body, a product's specification as typed and as sent (checked as the server will), the finder's
 * conditions as sent, a comparison's rows.
 */

export type { SpecFieldKind, SpecValue };

export interface ProductRef {
  id: string;
  name: string;
  sku?: string | null;
  status?: string;
}

export interface DeviceModel {
  id: string;
  name: string;
  code: string | null;
  brand: { id: string; name: string } | null;
  releasedOn: string | null;
  note: string | null;
  status: "active" | "archived";
  products: ProductRef[];
  accessories: ProductRef[];
  updatedAt: string;
}

export interface ProductModel {
  productId: string;
  productName: string;
  model: { id: string; name: string; code: string | null; releasedOn: string | null; brand: string | null } | null;
  fits: Array<{ id: string; name: string; code: string | null }>;
}

export interface Accessory {
  productId: string;
  name: string;
  sku: string | null;
  price: string;
  stockHere: string | null;
  branches: Array<{ locationId: string; name: string; stock: string }>;
}

export interface SpecField {
  id: string;
  key: string;
  label: string;
  kind: SpecFieldKind;
  unit: string | null;
  choices: string[];
  template: string | null;
  sortOrder: number;
  status: "active" | "archived";
  /** BT A shared (D-774): absent on an older server: true. */
  filterable?: boolean;
  comparable?: boolean;
}

export interface SpecProduct {
  productId: string;
  name: string;
  sku: string | null;
  price: string;
  brand: { id: string; name: string } | null;
  model: { id: string; name: string; code: string | null; releasedOn: string | null } | null;
  values: Record<string, SpecValue>;
  stockHere: string | null;
}

export type ModelDraft = {
  id: string | null;
  name: string;
  code: string;
  brandId: string;
  releasedOn: string;
  note: string;
  status: "active" | "archived";
  products: ProductRef[];
  accessories: ProductRef[];
};

export const blankModel = (): ModelDraft => ({ id: null, name: "", code: "", brandId: "", releasedOn: "", note: "", status: "active", products: [], accessories: [] });

export const modelDraftOf = (model: DeviceModel): ModelDraft => ({
  id: model.id,
  name: model.name,
  code: model.code ?? "",
  brandId: model.brand?.id ?? "",
  releasedOn: model.releasedOn ?? "",
  note: model.note ?? "",
  status: model.status,
  products: model.products.map(({ id, name }) => ({ id, name })),
  accessories: model.accessories.map(({ id, name }) => ({ id, name })),
});

/** What a model's save sends: blanks as none, the products and accessories whole. */
export function modelBodyOf(draft: ModelDraft) {
  return {
    name: draft.name.trim(),
    code: draft.code.trim() || null,
    brandId: draft.brandId || null,
    releasedOn: draft.releasedOn || null,
    note: draft.note.trim() || null,
    status: draft.status,
    productIds: draft.products.map((product) => product.id),
    accessoryIds: draft.accessories.map((product) => product.id),
  };
}

/** A specification as the card types it: numbers and words as text, yes/no as "yes" / "no" / "" (not said). */
export type SpecDraft = Record<string, string>;

export function specDraftOf(fields: readonly SpecField[], values: Record<string, SpecValue>): SpecDraft {
  const draft: SpecDraft = {};
  for (const field of fields) {
    const value = values[field.key];
    draft[field.key] = value === undefined ? "" : field.kind === "yes_no" ? (value === true ? "yes" : "no") : String(value);
  }
  return draft;
}

/** The card's values as sent (numbers as numbers, yes/no as true/false, empty as null), with every problem by key. */
export function specBodyOf(fields: readonly SpecField[], draft: SpecDraft): { values: Record<string, SpecValue | null>; errors: Record<string, string[]> } {
  const raw: Record<string, unknown> = {};
  for (const field of fields) {
    const typed = (draft[field.key] ?? "").trim();
    raw[field.key] = typed === "" ? null : field.kind === "yes_no" ? typed === "yes" : field.kind === "number" ? typed.replace(",", ".") : typed;
  }
  const { values, errors } = specValuesProblems(fields, raw);
  const out: Record<string, SpecValue | null> = {};
  for (const field of fields) out[field.key] = values[field.key] ?? null;
  return { values: out, errors };
}

/** One finder condition as the screen holds it. */
export type FinderCondition = { key: string; min: string; max: string; anyOf: string[]; is: "" | "yes" | "no"; contains: string };

export const blankCondition = (key: string): FinderCondition => ({ key, min: "", max: "", anyOf: [], is: "", contains: "" });

/** The conditions as the finder sends them; an empty one is left out. */
export function filtersOf(fields: readonly SpecField[], conditions: readonly FinderCondition[]) {
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const out: Array<{ key: string; min?: number; max?: number; anyOf?: string[]; is?: boolean; contains?: string }> = [];
  for (const condition of conditions) {
    const field = byKey.get(condition.key);
    if (!field) continue;
    if (field.kind === "number") {
      const min = condition.min.trim() === "" ? undefined : Number(condition.min.replace(",", "."));
      const max = condition.max.trim() === "" ? undefined : Number(condition.max.replace(",", "."));
      if ((min !== undefined && Number.isFinite(min)) || (max !== undefined && Number.isFinite(max))) {
        out.push({ key: field.key, ...(min !== undefined && Number.isFinite(min) ? { min } : {}), ...(max !== undefined && Number.isFinite(max) ? { max } : {}) });
      }
    } else if (field.kind === "choice") {
      if (condition.anyOf.length) out.push({ key: field.key, anyOf: [...condition.anyOf] });
    } else if (field.kind === "yes_no") {
      if (condition.is) out.push({ key: field.key, is: condition.is === "yes" });
    } else if (condition.contains.trim()) {
      out.push({ key: field.key, contains: condition.contains.trim() });
    }
  }
  return out;
}

export const COMPARE_MAX = 4;

/** The comparison's picks: a product added once, at most four (the fifth is refused: false). */
export function togglePick(picked: readonly string[], productId: string): string[] | false {
  if (picked.includes(productId)) return picked.filter((id) => id !== productId);
  if (picked.length >= COMPARE_MAX) return false;
  return [...picked, productId];
}

/** An option template as `GET /api/global-variants` lists it (lib/catalog/global-variants.ts). */
export type OptionType = "text" | "color";

export interface OptionTemplateValue {
  _id: string;
  value: string;
  /** `#rrggbb`, on colour templates. */
  colorCode?: string;
  position: number;
}

export interface OptionTemplate {
  _id: string;
  name: string;
  type: OptionType;
  values: OptionTemplateValue[];
  position: number;
  isActive: boolean;
  /** The version an edit is pinned to (lib/catalog/edit-version.ts). */
  updatedAt?: string;
}

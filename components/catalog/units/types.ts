/** A unit as `GET /api/units` lists it (lib/catalog/units.ts, `UnitRow`). */
export interface UnitItem {
  _id: string;
  name: string;
  symbol: string;
  /** 0–6: 0 is whole numbers, 3 is 0.250 kg. */
  decimals: number;
  isActive: boolean;
  /** Products that use the unit. */
  productCount: number;
  /** The version an edit is pinned to (lib/catalog/edit-version.ts). */
  updatedAt?: string;
}

import * as z from "zod";
import { CATEGORY_ICON_MAX, isCategoryIcon } from "@/lib/catalog/category-icons";

/**
 * What a category, brand or unit create/update may carry. Shapes only: the
 * services (lib/catalog) own the rules (tree depth, slug, guards).
 */

const Ref = z.string().trim().regex(/^[a-f0-9]{24}$/i, "Choose a valid entry");
const ClearableRef = Ref.nullable().optional().or(z.literal("").transform(() => null));

export const CategoryInputSchema = z.object({
  name: z.string().trim().min(1, "Category name is required").max(100),
  slug: z.string().trim().max(120).nullable().optional(),
  description: z.string().max(500).nullable().optional(),
  image: z.string().max(2048).nullable().optional(),
  /** A built-in icon's key (lib/catalog/category-icons.ts); empty or null removes it. */
  icon: z
    .string()
    .max(CATEGORY_ICON_MAX)
    .refine((value) => value === "" || isCategoryIcon(value), "Choose one of the icons")
    .nullable()
    .optional(),
  parentId: ClearableRef,
  taxGroupId: ClearableRef,
  /** The loyalty % its products take when they set none; null takes the parent's (lib/loyalty/earn-rates.ts). */
  loyaltyEarnPercent: z.number().finite().min(0, "Loyalty points cannot be below 0%").max(100, "Loyalty points cannot be above 100%").nullable().optional(),
  order: z.number().int().min(-100000).max(100000).optional(),
  isActive: z.boolean().optional(),
  options: z
    .array(
      z.object({
        _id: z.string().max(64),
        name: z.string().trim().min(1).max(100),
        position: z.number().optional(),
        values: z
          .array(
            z.object({
              _id: z.string().max(64),
              value: z.string().trim().min(1).max(100),
              colorCode: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
              position: z.number().optional(),
            }),
          )
          .max(100),
      }),
    )
    .max(10)
    .optional(),
});

export const UpdateCategorySchema = CategoryInputSchema.partial();

export const BrandInputSchema = z.object({
  name: z.string().trim().min(1, "Brand name is required").max(100),
  slug: z.string().trim().max(120).nullable().optional(),
  description: z.string().max(500).nullable().optional(),
  logo: z.string().max(2048).nullable().optional(),
  website: z.string().trim().max(300).nullable().optional(),
  order: z.number().int().min(-100000).max(100000).optional(),
  isActive: z.boolean().optional(),
});

export const UpdateBrandSchema = BrandInputSchema.partial();

export const UnitInputSchema = z.object({
  name: z.string().trim().min(1, "Unit name is required").max(50),
  symbol: z.string().trim().min(1, "Unit symbol is required").max(10),
  decimals: z.number().int().min(0).max(6).optional(),
  isActive: z.boolean().optional(),
});

export const UpdateUnitSchema = UnitInputSchema.partial();

/**
 * An edit form's save: the `updatedAt` (ms) it read, when it sends one — the
 * record's routes pin the change to it (lib/catalog/edit-version.ts). The
 * import and the list's flags send none.
 */
export const EditVersionSchema = z.object({ version: z.number().int().min(0).optional() });

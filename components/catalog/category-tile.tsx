import { Package } from "@/components/icons/i/package";
import { CATEGORY_ICON_COMPONENTS } from "@/components/catalog/category-icon";
import { CATEGORY_TONES, categoryToneFor } from "@/components/ui/avatar";
import { isCategoryIcon } from "@/lib/catalog/category-icons";
import { cn } from "@/lib/utils";

/**
 * POS-090: a category's tile as the till's category rail draws it: the category's own icon on its colour's soft fill. A
 * category with no icon wears the general box, one with no colour the colour its `seed` (a name) picks. A product wears its
 * category's. Decorative: the name is always written beside it. The parent gives it a size (`size-8`); it rounds itself.
 */
export function CategoryTile({ icon, color, seed, className }: { icon?: string | null; color?: string | null; seed: string; className?: string }) {
  const tone = CATEGORY_TONES.find((candidate) => candidate.name === color) ?? categoryToneFor(seed);
  const Icon = isCategoryIcon(icon) ? CATEGORY_ICON_COMPONENTS[icon] : Package;
  return (
    <span aria-hidden data-category-tile="" className={cn("flex size-8 shrink-0 items-center justify-center rounded-tile", tone.className, className)}>
      <Icon className="size-4" />
    </span>
  );
}

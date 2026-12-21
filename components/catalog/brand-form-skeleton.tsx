import { AdminFormSkeleton } from "@/components/common/admin-form-skeleton";

/**
 * Placeholder for `BrandForm`. Kept outside the form so the create/edit route
 * segments can render it from their own `loading.tsx` — see
 * [category-form-skeleton] for why those files are required.
 */
export function BrandFormSkeleton() {
  return (
    <AdminFormSkeleton
      // Outer `space-y-6`, body grid `gap-4` with `space-y-4` columns.
      spacing="6"
      gridSpacing="4"
      headerActions={2}
      badges={1}
      mainCards={[
        {
          titleWidth: "w-20",
          blocks: [
            { type: "field", labelWidth: "w-16" },
            { type: "field", labelWidth: "w-12" },
            { type: "textarea", lines: 4, labelWidth: "w-24" },
            { type: "field", labelWidth: "w-20" },
            // The website field's helper line.
            { type: "block", height: "h-4" },
          ],
        },
        {
          titleWidth: "w-16",
          blocks: [
            { type: "dropzone" },
            // The logo field's helper line.
            { type: "block", height: "h-4" },
          ],
        },
      ]}
      sideCards={[
        { titleWidth: "w-16", blocks: [{ type: "toggle" }] },
        { titleWidth: "w-28", blocks: [{ type: "field", labelWidth: "w-24" }] },
      ]}
    />
  );
}

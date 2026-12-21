import { AdminFormSkeleton } from "@/components/common/admin-form-skeleton";

/**
 * Placeholder for `CategoryForm`.
 *
 * Lives outside the form so `loading.tsx` in the create/edit route segments can
 * render the same shape. Without those files the list's
 * `products/categories/loading.tsx` would apply — Next uses a segment's loading
 * boundary for its whole subtree — and the form routes would flash a *list*
 * skeleton before this one.
 */
export function CategoryFormSkeleton() {
  return (
    <AdminFormSkeleton
      // The form is `space-y-6` on the outside but its body grid is `gap-4`
      // with `space-y-4` columns.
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
          ],
        },
        { titleWidth: "w-16", blocks: [{ type: "dropzone" }] },
        { titleWidth: "w-20", description: true, blocks: [{ type: "block", height: "h-8" }] },
      ]}
      sideCards={[
        { titleWidth: "w-16", blocks: [{ type: "toggle" }] },
        {
          titleWidth: "w-28",
          blocks: [
            { type: "field", labelWidth: "w-28" },
            { type: "field", labelWidth: "w-20" },
            { type: "field", labelWidth: "w-24" },
          ],
        },
      ]}
    />
  );
}

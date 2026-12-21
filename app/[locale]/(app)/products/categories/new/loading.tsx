import { CategoryFormSkeleton } from "@/components/catalog/category-form-skeleton";

// Shadows products/categories/loading.tsx, which would otherwise apply here and
// flash a list skeleton on the way to a form.
export default function NewCategoryLoading() {
  return <CategoryFormSkeleton />;
}

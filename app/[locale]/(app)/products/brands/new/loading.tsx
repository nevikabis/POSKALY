import { BrandFormSkeleton } from "@/components/catalog/brand-form-skeleton";

// Shadows products/brands/loading.tsx, which would otherwise apply here and
// flash a list skeleton on the way to a form.
export default function NewBrandLoading() {
  return <BrandFormSkeleton />;
}

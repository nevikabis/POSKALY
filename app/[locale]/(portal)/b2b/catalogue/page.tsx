import { Suspense } from "react";
import { B2bCatalogue } from "@/components/b2b/portal/b2b-catalogue";

export const dynamic = "force-dynamic";

/** The catalogue reads `?product=` for the product sheet, so it sits in Suspense. */
export default function Page() {
  return (
    <Suspense fallback={null}>
      <B2bCatalogue />
    </Suspense>
  );
}

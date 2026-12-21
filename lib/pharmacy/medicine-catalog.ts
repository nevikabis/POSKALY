import { db } from "@/lib/pg/client";
import type { Executor } from "@/lib/pg/transaction";
import type { POSProduct } from "@/lib/pos/pos-types";
import { medicinesOn } from "./medicine-access";
import { medicineSummaries } from "./medicine-profiles";

/**
 * BT T1 Pharmacy (D-757): the medicine line on the products the tills list (the grid, the offline snapshot and delta, a
 * scan's answer), so a pharmacist sees "Paracetamol 500 mg · tablet" under the brand and finds it by its generic offline
 * too. Only while the shop has the feature (a pharmacy); a product without a medicine carries none.
 */
export async function withMedicines(products: POSProduct[], executor: Executor = db): Promise<POSProduct[]> {
  if (products.length === 0 || !(await medicinesOn())) return products;
  const summaries = await medicineSummaries(
    products.map((product) => product._id),
    executor,
  );
  if (summaries.size === 0) return products;
  return products.map((product) => {
    const medicine = summaries.get(product._id);
    return medicine ? { ...product, medicine } : product;
  });
}

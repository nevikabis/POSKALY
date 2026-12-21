import { PHARMACY_CONTRACTS } from "@/lib/contracts/pharmacy";
import { contractRouter } from "@/lib/contracts/next-router";
import { fridgeList, medicineMarksOf } from "@/lib/pharmacy/cold-chain";
import { createGeneric, listGenerics, updateGeneric } from "@/lib/pharmacy/generics";
import { PHARMACY_FEATURE } from "@/lib/pharmacy/medicine-access";
import { medicineAlternatives, readMedicineProfile, saveMedicineProfile } from "@/lib/pharmacy/medicine-profiles";

/** BT port wave 1 (posmic apps/api/src/modules/pharmacy): the medicine master, a pharmacy's shop only. */
export const { GET, POST, PUT, PATCH, DELETE } = contractRouter({
  area: "pharmacy",
  feature: PHARMACY_FEATURE,
  contracts: PHARMACY_CONTRACTS,
  handlers: {
    "pharmacy.generics.list": ({ query }) => listGenerics(query),
    "pharmacy.generics.create": ({ body }) => createGeneric(body),
    "pharmacy.generics.update": ({ params, body }) => updateGeneric(params.id, body),
    "pharmacy.medicines.get": ({ params }) => readMedicineProfile(params.id),
    "pharmacy.medicines.alternatives": ({ params, query }) => medicineAlternatives(params.id, { locationId: query.locationId ?? null }),
    "pharmacy.medicines.marks": ({ query }) =>
      medicineMarksOf(
        String(query.ids)
          .split(",")
          .map((id: string) => id.trim())
          .filter(Boolean),
      ),
    "pharmacy.fridge.read": ({ query }) => fridgeList(query.locationId),
    "pharmacy.medicines.set": ({ params, body, audit }) => saveMedicineProfile(params.id, body, { audit }),
  },
});

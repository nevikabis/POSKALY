import { SPECIFICATIONS_CONTRACTS } from "@/lib/contracts/specifications";
import { contractRouter } from "@/lib/contracts/next-router";
import { compareProducts, findBySpec, readProductSpec, saveProductSpec } from "@/lib/specifications/product-specs";
import { addSpecTemplate, createSpecField, listSpecFields, updateSpecField } from "@/lib/specifications/spec-fields";

/** BT port wave 1 (posmic apps/api/src/modules/specifications): spec fields and product specs, the shared `spec` switch. */
export const { GET, POST, PUT, PATCH, DELETE } = contractRouter({
  area: "specifications",
  feature: "spec",
  contracts: SPECIFICATIONS_CONTRACTS,
  handlers: {
    "specifications.fields.find": ({ query }) => listSpecFields({ status: query.status ?? null }),
    "specifications.fields.create": ({ body }) => createSpecField(body),
    "specifications.fields.update": ({ params, body }) => updateSpecField(params.id, body),
    "specifications.templates.add": ({ params }) => addSpecTemplate(params.name),
    "specifications.product.get": ({ params }) => readProductSpec(params.productId),
    "specifications.product.save": ({ params, body }) => saveProductSpec(params.productId, { values: body.values }),
    "specifications.find": ({ body }) => findBySpec(body),
    "specifications.compare": ({ query }) => compareProducts(String(query.ids).split(","), { locationId: query.locationId ?? null }),
  },
});

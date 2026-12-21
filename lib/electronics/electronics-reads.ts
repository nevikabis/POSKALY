import "server-only";
import { serverApi } from "@/lib/api/server";
import { readOf } from "@/lib/billing/billing-reads";
import type { Read } from "@/lib/billing/billing-view";
import type { DeviceProfile } from "./electronics-view";
import type { ProductModel, SpecField, SpecValue } from "./models-view";
import type { GradePrices } from "@/components/electronics/grade-prices-card";
import type { CrossSell } from "@/components/electronics/cross-sell-card";

/** BT T3 Electronics (D-771): the product editor's reads of a serial item's grade prices (type-only) and its cross-sell suggestions. */
export async function readGradePrices(productId: string): Promise<Read<GradePrices>> {
  const api = await serverApi();
  return readOf(await api.GET("/api/v1/electronics/devices/{productId}/grade-prices", { params: { path: { productId } } })) as Read<GradePrices>;
}

export async function readCrossSell(productId: string): Promise<Read<CrossSell>> {
  const api = await serverApi();
  return readOf(await api.GET("/api/v1/cross-sell/{productId}", { params: { path: { productId } } })) as Read<CrossSell>;
}

/**
 * BT T1 Electronics (D-769): the product editor's read of a device's profile (`electronics.devices.get`, an electronics
 * shop's alone), as the person whose page it is: a refusal is the card's message, not the page's failure.
 */
export async function readDeviceProfile(productId: string): Promise<Read<DeviceProfile>> {
  const api = await serverApi();
  return readOf(await api.GET("/api/v1/electronics/devices/{productId}", { params: { path: { productId } } })) as Read<DeviceProfile>;
}

/**
 * BT T2 Electronics (D-770): the product editor's reads of a product's model (Settings → Inventory "Models") and of its
 * specification with the shop's active fields ("Specifications"), as the person whose page it is.
 */
export async function readProductModel(productId: string): Promise<Read<ProductModel>> {
  const api = await serverApi();
  return readOf(await api.GET("/api/v1/device-models/products/{productId}", { params: { path: { productId } } })) as Read<ProductModel>;
}

export async function readProductSpec(productId: string): Promise<Read<{ fields: SpecField[]; values: Record<string, SpecValue> }>> {
  const api = await serverApi();
  const [fields, spec] = await Promise.all([
    api.GET("/api/v1/specifications/fields", { params: { query: { status: "active" } } }),
    api.GET("/api/v1/specifications/products/{productId}", { params: { path: { productId } } }),
  ]);
  const fieldsRead = readOf(fields) as Read<{ fields: SpecField[] }>;
  if (!fieldsRead.ok) return fieldsRead;
  const specRead = readOf(spec) as Read<{ values: Record<string, SpecValue> }>;
  if (!specRead.ok) return specRead;
  return { ok: true, data: { fields: fieldsRead.data.fields, values: specRead.data.values } };
}

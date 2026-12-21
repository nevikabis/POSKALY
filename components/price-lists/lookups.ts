import { apiClient } from "@/lib/api/client";
import type { EntityPick } from "./entity-picker";

/** Searches the screens share: customers, customer groups, branches and products as `EntityPick`s. */
export async function searchCustomers(term: string): Promise<EntityPick[]> {
  const data = await apiClient.get<{ items: Array<{ id: string; name: string; phone?: string; company?: string }> }>("/api/v1/customers", { query: { limit: 8, status: "active", ...(term ? { search: term } : {}) } });
  return data.items.map((row) => ({ id: row.id, name: row.name, hint: row.company || row.phone || null }));
}

export async function searchProducts(term: string): Promise<EntityPick[]> {
  const data = await apiClient.get<{ items: Array<{ _id: string; name: string; sku?: string | null }> }>("/api/v1/products", { query: { limit: 8, status: "active", ...(term ? { search: term } : {}) } });
  return data.items.map((row) => ({ id: row._id, name: row.name, hint: row.sku ?? null }));
}

export async function listGroups(): Promise<EntityPick[]> {
  const data = await apiClient.get<{ groups: Array<{ id: string; name: string }> }>("/api/v1/customer-groups");
  return data.groups.map((row) => ({ id: row.id, name: row.name }));
}

export async function listBranches(): Promise<EntityPick[]> {
  const data = await apiClient.get<{ locations: Array<{ id: string; name: string }> }>("/api/v1/locations");
  return data.locations.map((row) => ({ id: row.id, name: row.name }));
}

import type { Role } from "../b2b-api";

/** CG3 W3-T10: the company's side of the API, as the pages read it (the contracts leave these answers loose). */

export interface Account {
  portalUserId: string;
  customerId: string;
  companyName: string;
  contactName: string;
  role: Role;
}

export type SessionState =
  | { status: "loading" }
  | { status: "out" }
  | { status: "choosing"; accounts: Account[] }
  | { status: "in"; accounts: Account[]; current: Account & { approvalOver: string | null; companyApprovalOver: string | null } };

export interface CartLineWire {
  productId: string;
  variantId: string | null;
  name: string;
  sku: string | null;
  imageUrl: string | null;
  qty: number;
  unitPrice: number;
  lineTotal: number;
  stock: { tracked: boolean; available: number; backordered: number };
}

export interface CartWire {
  lines: CartLineWire[];
  count: number;
  currency: string | null;
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  total: number;
  credit: { available: number; limit: number; overBy: number };
  approval: { needed: boolean; limit: number | null; overBy: number; approvers: string[] };
  customerPo: string | null;
  requestedOn: string | null;
  note: string | null;
  deliveryAddressId: string | null;
  addresses: Array<{ id: string; label: string; text: string }>;
  canOrder: boolean;
}

export interface CatalogueItemWire {
  id: string;
  name: string;
  sku: string | null;
  imageUrl: string | null;
  category: string | null;
  price: number;
  listPrice: number | null;
  tier: { price: number; minQty: number } | null;
  stock: "in" | "low" | "out";
  stockCount: number | null;
  currency: string;
  orderedBefore: boolean;
}

export interface OrderRowWire {
  id: string;
  number: string;
  status: "draft" | "confirmed" | "partly_delivered" | "delivered" | "closed" | "cancelled";
  createdAt: string;
  customerPo: string | null;
  placedBy: string | null;
  ordered: number;
  delivered: number;
  total: number;
  currency: string;
}

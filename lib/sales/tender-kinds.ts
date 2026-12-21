import type { TenderKind } from "@/lib/settings/sections/tenders";

/**
 * What the till needs to know about a tender kind without the server: the
 * registry's public face (lib/sales/tenders.ts is server-only because L1's
 * kinds settle against the database). The POS page builds this list from the
 * registry and hands it to the terminal, which offers a kind only when it is
 * here AND switched on in Settings → Tenders.
 */
export interface TenderKindMeta {
  kind: TenderKind;
  /** May be taken while the register has no connection (D-E21: store credit, loyalty and gift cards may not). */
  offline: boolean;
  /** Needs a customer on the sale. */
  requiresCustomer: boolean;
  /** Counts toward the drawer's expected cash (and may hand back change). */
  cash: boolean;
  /** Whether the tender dialog asks for a reference (a card slip, a transfer id). */
  reference: boolean;
}

/** The kinds T1 ships; L1 registers `store_credit`, `loyalty` and `gift_card` (never here). */
export const BUILTIN_TENDER_KINDS: readonly TenderKindMeta[] = [
  { kind: "cash", offline: true, requiresCustomer: false, cash: true, reference: false },
  { kind: "card", offline: true, requiresCustomer: false, cash: false, reference: true },
  { kind: "bkash", offline: true, requiresCustomer: false, cash: false, reference: true },
  { kind: "nagad", offline: true, requiresCustomer: false, cash: false, reference: true },
  { kind: "bank", offline: true, requiresCustomer: false, cash: false, reference: true },
  { kind: "manual", offline: true, requiresCustomer: false, cash: false, reference: true },
];

"use client";

import type { ReactNode } from "react";
import { FileText } from "@/components/icons/i/file-text";
import { ShoppingCart } from "@/components/icons/i/shopping-cart";
import { StickyNote } from "@/components/icons/i/sticky-note";
import { Truck } from "@/components/icons/i/truck";
import type { LucideIcon } from "@/components/icons/types";
import { hasPermission } from "@/lib/access/permissions";
import { NotesPanel } from "@/components/parties/notes-panel";
import { SupplierPurchasesTab } from "@/components/purchasing/supplier-purchases-tab";
import { SupplierStatementTab } from "@/components/payables/supplier-statement-tab";
import type { SupplierDetail } from "@/lib/suppliers/supplier-types";
import type { PartyNoteRow } from "@/lib/parties/party-notes";
import { SupplierForm } from "./supplier-form";

/**
 * The tabs of a supplier's page, as data. Append-only for later sessions
 * (BRIEF §12): P1 adds "Purchases" (orders, receipts, bills, returns), G2
 * "Statement" (bills, payments, aging) — one entry each with its component,
 * its `suppliers.tabs.<key>` label in the 18 locale files, and its permission.
 */

export interface SupplierTabContext {
  supplier: SupplierDetail;
  notes: PartyNoteRow[];
  permissions: readonly string[];
  refresh: () => Promise<void>;
  onSupplierChange: (supplier: SupplierDetail) => void;
  onNoteAdded: (note: PartyNoteRow) => void;
}

export interface SupplierTabDefinition {
  key: string;
  label: string;
  icon: LucideIcon;
  permission?: readonly string[];
  render: (context: SupplierTabContext) => ReactNode;
}

export const SUPPLIER_DETAIL_TABS: SupplierTabDefinition[] = [
  {
    key: "details",
    label: "Details",
    icon: Truck,
    render: ({ supplier, permissions, onSupplierChange, refresh }) => (
      <SupplierForm
        key={supplier.updatedAt}
        supplier={supplier}
        readOnly={!hasPermission(permissions, "suppliers.edit")}
        onSaved={onSupplierChange}
        onReload={refresh}
      />
    ),
  },
  {
    key: "notes",
    label: "Notes",
    icon: StickyNote,
    render: ({ supplier, notes, permissions, onNoteAdded }) => (
      <div className="max-w-3xl">
        <NotesPanel
          notesUrl={`/api/suppliers/${supplier.id}/notes`}
          notes={notes}
          onAdded={onNoteAdded}
          canWrite={hasPermission(permissions, "suppliers.edit")}
        />
      </div>
    ),
  },
  // P1: orders, bills, payments and the documents with a running balance.
  {
    key: "purchases",
    label: "Purchases",
    icon: ShoppingCart,
    permission: ["purchasing.view"],
    render: ({ supplier, permissions }) => <SupplierPurchasesTab supplierId={supplier.id} permissions={permissions} />,
  },
  // G2: bills, payments and credits with a running balance, and how overdue it is.
  {
    key: "statement",
    label: "Statement",
    icon: FileText,
    permission: ["accounting.view", "purchasing.view"],
    render: (context) => <SupplierStatementTab {...context} />,
  },
];

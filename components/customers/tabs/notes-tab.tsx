"use client";

import { hasPermission } from "@/lib/access/permissions";
import { NotesPanel } from "@/components/parties/notes-panel";
import type { CustomerTabContext } from "../customer-tabs";

/** The customer's signed notes; anyone who may edit customers adds one. */
export function CustomerNotesTab({ customer, notes, permissions, onNoteAdded }: CustomerTabContext) {
  // Full width, as the customer's other tabs and the header above them.
  return (
    <NotesPanel
      notesUrl={`/api/customers/${customer.id}/notes`}
      notes={notes}
      onAdded={onNoteAdded}
      canWrite={hasPermission(permissions, "customers.edit")}
    />
  );
}

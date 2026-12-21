import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/**
 * The one journal line (the New journal form's, P-B-4): a bordered row in a grid of labelled fields, the account first and
 * widest (never under 240 so its code and name read in full), then a second field, the two amounts and the remove button.
 * The New journal form and the journal template editor both draw their lines with it, so a line looks and breaks the
 * same on both. Every field has its label above it (D-24); the row holds up to 5 columns:
 * account (and memo under it) · branch or cost centre · debit · credit (or percent · side) · remove.
 */
export const JOURNAL_LINE_GRID = "md:grid-cols-[minmax(240px,2fr)_minmax(0,1fr)_120px_120px_auto]";

export function JournalLineRow({ invalid = false, className, children }: { invalid?: boolean; className?: string; children: ReactNode }) {
  return (
    <li className={cn("grid gap-2 rounded-md border p-3 md:items-end", JOURNAL_LINE_GRID, invalid && "border-destructive", className)}>{children}</li>
  );
}

/** A field of a journal line: its label above (small), then the control. */
export function JournalLineField({ label, required = false, className, children }: { label: ReactNode; required?: boolean; className?: string; children: ReactNode }) {
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <Label className="text-xs" required={required}>
        {label}
      </Label>
      {children}
    </div>
  );
}

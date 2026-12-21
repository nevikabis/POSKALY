import * as React from "react";

import { cn } from "@/lib/utils";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

/** One fact of a record: a label and what it says. A fact with nothing to say is not drawn. */
export interface Fact {
  key?: string;
  label: React.ReactNode;
  value: React.ReactNode;
}

/** Whether a value has something to show: not missing, not false, not empty text. A dash is a value: a caller that wants a fact shown as unknown passes one. */
export function hasFactValue(value: React.ReactNode): boolean {
  return !(value === undefined || value === null || value === false || value === "");
}

/**
 * One row of a fact list (B2): 36px high at least, the label in Ink 3 on the start side, the value in Ink on the
 * end side, a hairline between rows. For a row a caller builds itself (a company line, a badge) inside `FactList`.
 */
function FactRow({ label, children, className }: { label: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div data-slot="fact-row" className={cn("flex min-h-9 items-center justify-between gap-4 border-b border-border py-2 last:border-b-0", className)}>
      <dt className="shrink-0 text-caption text-ink-3">{label}</dt>
      <dd className="min-w-0 text-end text-body text-ink [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/**
 * The rail's "Details" card (B2): key and value rows, nothing else. A fact already shown in the record's header or
 * stat strip is never repeated here (the caller leaves it out), and an empty fact is not drawn. Draws nothing when
 * there is no fact to show.
 */
function FactList({ title, facts, children, className }: { title?: React.ReactNode; facts?: readonly Fact[]; children?: React.ReactNode; className?: string }) {
  const shown = (facts ?? []).filter((fact) => hasFactValue(fact.value));
  if (shown.length === 0 && !children) return null;
  return (
    <Card data-slot="fact-list" className={cn("gap-2", className)}>
      {title ? (
        <CardHeader>
          <CardTitle>{title}</CardTitle>
        </CardHeader>
      ) : null}
      <CardContent>
        <dl className="m-0">
          {shown.map((fact, index) => (
            <FactRow key={fact.key ?? index} label={fact.label}>
              {fact.value}
            </FactRow>
          ))}
          {children}
        </dl>
      </CardContent>
    </Card>
  );
}

export { FactList, FactRow };

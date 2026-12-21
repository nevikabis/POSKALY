"use client";

import * as React from "react";
import { BadgeCheck } from "@/components/icons/i/badge-check";
import { useTranslations } from "next-intl";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { cn } from "@/lib/utils";

export interface SalespersonChoice {
  id: string;
  name: string;
}

const NONE = "__none__";
const cacheKey = (locationId: string) => `posify:salespeople:${locationId}`;

/**
 * G12: who made the sale on the floor, picked from the active team at the
 * branch (GET /api/sales/salespeople). The till and the back-office sale form
 * share it. The list is kept in the browser per branch, so an offline till
 * still offers the names it last saw.
 */
export function SalespersonPicker({
  locationId,
  value,
  onChange,
  required,
  className,
}: {
  locationId: string;
  value: SalespersonChoice | null;
  onChange: (next: SalespersonChoice | null) => void;
  required: boolean;
  className?: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [people, setPeople] = React.useState<SalespersonChoice[]>([]);

  React.useEffect(() => {
    if (!locationId) return;
    let live = true;
    try {
      const cached = window.localStorage.getItem(cacheKey(locationId));
      if (cached) setPeople(JSON.parse(cached) as SalespersonChoice[]);
    } catch {
      // No stored list: wait for the server's.
    }
    void fetch(`/api/sales/salespeople?locationId=${encodeURIComponent(locationId)}`)
      .then((res) => res.json())
      .then((json: { success?: boolean; data?: { salespeople?: SalespersonChoice[] } }) => {
        if (!live || !json.success || !json.data?.salespeople) return;
        setPeople(json.data.salespeople);
        try {
          window.localStorage.setItem(cacheKey(locationId), JSON.stringify(json.data.salespeople));
        } catch {
          // A full or blocked storage only costs the offline list.
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [locationId]);

  const missing = required && !value;
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <BadgeCheck className={cn("h-4 w-4 shrink-0", missing ? "text-status-danger-ink" : "text-ink-3")} aria-hidden />
      <Select
        value={value?.id ?? NONE}
        onValueChange={(id) => onChange(id === NONE ? null : (people.find((person) => person.id === id) ?? null))}
      >
        <SelectTrigger
          className={cn("h-9 w-full text-small", missing && "border-status-danger")}
          aria-label={tSafe("sales.salesperson.label", "Salesperson")}
          aria-invalid={missing || undefined}
        >
          <SelectValue placeholder={tSafe("sales.salesperson.label", "Salesperson")} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>
            {required ? tSafe("sales.salesperson.choose", "Choose the salesperson") : tSafe("sales.salesperson.none", "No salesperson")}
          </SelectItem>
          {people.map((person) => (
            <SelectItem key={person.id} value={person.id}>
              {person.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { registerReceiptSlot } from "@/components/pos/receipt-slots";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { gymGet, type Group } from "@/lib/gym/gym-api";
import type { SaleDetail } from "@/lib/sales/sale-read";

/**
 * Gym & Club fixes (B10): a couple's or family plan sold at the till makes its group with the payer alone; the sale-complete screen
 * says "Add the other members", linking to the payer's member page (`/gym/members?customer=<id>`, which opens their card). It reads
 * the payer's groups (a gym key): a cashier without one, or a sale with no such plan, sees nothing.
 */

/** The shared plan the sale just made that still has seats to fill (couple or family; a company is no member itself). Pure. */
export function groupToFill(groups: readonly Group[], saleId: string): Group | null {
  return groups.find((group) => group.membership.saleId === saleId && (group.kind === "couple" || group.kind === "family") && group.activeMembers < group.maxMembers) ?? null;
}

function AddOtherMembers({ sale }: { sale: SaleDetail }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [group, setGroup] = useState<Group | null>(null);
  const customerId = sale.customerId;
  const hasService = sale.lines.some((line) => line.kind === "service");

  useEffect(() => {
    if (!customerId || !hasService) return;
    let live = true;
    gymGet<{ groups: Group[] }>(`/customers/${customerId}/groups`)
      .then((answer) => live && setGroup(groupToFill(answer.groups, sale.id)))
      .catch(() => live && setGroup(null));
    return () => {
      live = false;
    };
  }, [customerId, hasService, sale.id]);

  if (!group || !customerId) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-border p-3 text-small" data-testid="gym-add-other-members">
      <span>{tSafe("gym.complete.otherMembers", "{plan} has room for {count} more: add the other members.", { plan: group.planName, count: group.maxMembers - group.activeMembers })}</span>
      <Button asChild size="sm" variant="secondary">
        <Link href={`/gym/members?customer=${encodeURIComponent(customerId)}`}>{tSafe("gym.complete.addMembers", "Add the other members")}</Link>
      </Button>
    </div>
  );
}

registerReceiptSlot({
  name: "gym-group-members",
  complete: (sale) => (sale ? <AddOtherMembers sale={sale} /> : null),
});

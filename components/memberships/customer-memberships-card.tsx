"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { BadgeCheck } from "@/components/icons/i/badge-check";
import Link from "@/components/language/link";
import { FormSection } from "@/components/common/form-layout";
import { StatusMark } from "@/components/patterns/status-mark";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { customerHoldings, type CustomerHolding } from "@/lib/memberships/memberships-client";
import { formatDay, leftPercent, relativeDay } from "./memberships-format";
import { HOLDING_STATES, HOLDING_STATE_WORDS } from "./states";

/**
 * CG3 W3-T6 (SV26, G13.1): the customer record's card of what the customer holds: each package (what is left, when it ends)
 * and membership (when it ends), with its status, linking to the plan's page. One call site in `customer-detail.tsx`, under the
 * header strip. It shows nothing for a customer who holds nothing, while loading, when the plan lacks memberships, or when the
 * viewer lacks `memberships.view` (the route refuses; the card says nothing instead of an error on a page about someone else).
 */
export function CustomerMembershipsCard({ customerId, permissions }: { customerId: string; permissions: readonly string[] }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const allowed = permissions.includes("memberships.view");
  const [holdings, setHoldings] = useState<CustomerHolding[]>([]);

  useEffect(() => {
    if (!allowed) return;
    let live = true;
    customerHoldings(customerId, { includeEnded: false })
      .then((answer) => live && setHoldings(answer.holdings))
      .catch(() => live && setHoldings([]));
    return () => {
      live = false;
    };
  }, [customerId, allowed]);

  if (!allowed || holdings.length === 0) return null;
  return (
    <div data-testid="customer-memberships-card">
      <FormSection
        title={
          <span className="flex items-center gap-2">
            <BadgeCheck className="size-4 text-cat-violet-ink" aria-hidden />
            {tSafe("cg3Memberships.title", "Memberships")}
          </span>
        }
        fullWidth
      >
        <ul className="divide-y divide-border">
          {holdings.map((holding) => (
            <li key={holding.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5">
              <div className="min-w-0">
                <Link href={`/customers/memberships/held/${holding.id}`} className="block truncate text-body font-medium text-ink underline-offset-4 hover:underline">
                  {holding.planName}
                </Link>
                <span className="text-caption text-ink-3">
                  {holding.kind === "package" ? `${tSafe("cg3Memberships.leftOf", "{left} of {total}", { left: holding.left, total: holding.total })} (${leftPercent(holding.left, holding.total)}%)` : tSafe("cg3Memberships.membership", "Membership")}
                  {holding.endsOn ? ` · ${tSafe("cg3Memberships.endsOn", "Ends {date}", { date: formatDay(holding.endsOn, locale) })} · ${relativeDay(holding.endsOn, locale)}` : ""}
                </span>
              </div>
              <StatusMark entry={HOLDING_STATES[holding.state]} look="cell" label={tSafe(HOLDING_STATES[holding.state].labelKey, HOLDING_STATE_WORDS[holding.state])} />
            </li>
          ))}
        </ul>
      </FormSection>
    </div>
  );
}

"use client";

import { IconTile } from "@/components/common/icon-tile";
import * as React from "react";
import { useTranslations } from "next-intl";
import { Mail } from "@/components/icons/i/mail";
import { Phone } from "@/components/icons/i/phone";
import { Search } from "@/components/icons/i/search";
import { UserCheck } from "@/components/icons/i/user-check";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/restaurant/ui/button";
import { Input } from "@/components/ui/input";
import { CustomerBadges } from "@/components/customers/customer-badges";
import type { POSCustomer } from "@/lib/pos/pos-types";
import { useCustomerSearch } from "@/components/pos/use-customer-search";

// The hook is its own module (the counter's customer row asks for it without this component); kept here under its old name.
export { useCustomerSearch };

/**
 * posify-cloud (RST12B, RG-06, D-350): the till's customer search, one component for the counter (pos-terminal.tsx)
 * and a restaurant tab (tab-customer-dialog.tsx). A name, phone or email of two characters or more asks the till's
 * search (`GET /api/v1/till/customers/search`, its decimals read back as numbers) while the server answers, and the
 * snapshot's recent customers offline or when it does not; a result is picked with `onSelect`.
 *
 * The text is the caller's (`query`), so the counter can clear it when its panel opens or closes and name a new
 * customer from it (`onCreateInstead`); the results are this component's own.
 */
export function POSCustomerSearch({
  query,
  onQueryChange,
  onSelect,
  fp,
  isOffline = false,
  offlineCustomers,
  reportReachable,
  reportUnreachable,
  onCreateInstead,
  inputRef,
  autoFocus = true,
}: {
  query: string;
  onQueryChange: (query: string) => void;
  onSelect: (customer: POSCustomer) => void;
  fp: (amount: number) => string;
  isOffline?: boolean;
  /** The snapshot's recent customers: searched offline, and when the server does not answer. */
  offlineCustomers?: readonly POSCustomer[] | null;
  reportReachable?: () => void;
  reportUnreachable?: () => void;
  /** Offered when nothing matches: name a new customer from the text. */
  onCreateInstead?: (text: string) => void;
  inputRef?: React.Ref<HTMLInputElement>;
  autoFocus?: boolean;
}) {
  const t = useTranslations();
  const tp = useTranslations("pos");
  const results = useCustomerSearch({ query, isOffline, offlineCustomers, reportReachable, reportUnreachable });

  return (
    <div className="space-y-3" data-customer-search="">
      <div className="relative">
        <Search className="absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={inputRef}
          placeholder={tp("customer.searchPlaceholder")}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          className="h-11 rounded-xl border-0 bg-muted/50 ps-10 focus-visible:bg-background focus-visible:ring-2 focus-visible:ring-primary/20"
          autoFocus={autoFocus}
        />
        {query ? (
          <Button
            variant="ghost"
            size="icon"
            className="absolute end-1.5 top-1/2 h-7 w-7 -translate-y-1/2 rounded-full"
            onClick={() => {
              onQueryChange("");
            }}
            aria-label={t("common.clear")}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        ) : null}
      </div>
      {query.length >= 2 && results.length > 0 ? (
        <div className="max-h-60 overflow-y-auto overscroll-contain">
          <div className="space-y-1">
            {results.map((row) => (
              <button key={row._id} type="button" className="flex w-full items-center gap-3 rounded-xl p-3 text-start transition-all hover:bg-muted/50 active:scale-[0.99]" onClick={() => onSelect(row)} data-customer-result={row.name}>
                <IconTile icon={<UserCheck />} shape="round" />
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <p className="truncate text-sm font-medium">{row.name}</p>
                    <CustomerBadges size="xs" tier={row.tier} group={row.groupName ? { name: row.groupName, colour: row.groupColour ?? null } : null} />
                  </div>
                  <div className="mt-0.5 flex items-center gap-3">
                    {row.email ? (
                      <span className="flex items-center gap-1 truncate text-xs text-muted-foreground">
                        <Mail className="h-3 w-3" />
                        {row.email}
                      </span>
                    ) : null}
                    {row.phone ? (
                      <span className="flex items-center gap-1 truncate text-xs text-muted-foreground">
                        <Phone className="h-3 w-3" />
                        {row.phone}
                      </span>
                    ) : null}
                  </div>
                </div>
                {row.due && row.due > 0 ? <span className="shrink-0 text-xs text-status-warning-ink">{tp("customer.owes", { amount: fp(row.due) })}</span> : null}
              </button>
            ))}
          </div>
        </div>
      ) : query.length >= 2 ? (
        <div className="py-8 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-muted/50">
            <Search className="h-6 w-6 opacity-30" />
          </div>
          <p className="text-sm text-muted-foreground">{tp("customer.noResults")}</p>
          {onCreateInstead ? (
            <Button variant="link" size="sm" className="mt-1 text-action-ink" onClick={() => onCreateInstead(query)}>
              {tp("customer.createInstead")}
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="py-8 text-center">
          <p className="text-sm text-muted-foreground">{isOffline ? tp("customer.searchHintOffline") : tp("customer.searchHint")}</p>
        </div>
      )}
    </div>
  );
}

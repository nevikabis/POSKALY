"use client";

import * as React from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Plus } from "@/components/icons/i/plus";
import { UserRound } from "@/components/icons/i/user-round";
import { X } from "@/components/icons/i/x";
import { CustomerBadges } from "@/components/customers/customer-badges";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { CustomerResults, type CustomerResultsKeys } from "@/components/pos/till/customer-results";
import { initialsOf } from "@/components/pos/till/product-picture";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { POSCustomer } from "@/lib/pos/pos-types";
import { cn } from "@/lib/utils";

/** The points-expiry sentence for the chosen customer's row title ("Points expire 5 May 2027"); null while they never do. */
function usePointsExpiryTitle(customer: POSCustomer | null, timeZone?: string): string | null {
  const tf = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  if (!customer?.pointsExpireAt) return null;
  const at = new Date(customer.pointsExpireAt);
  if (!Number.isFinite(at.getTime())) return null;
  let date: string;
  try {
    date = format.dateTime(at, { dateStyle: "medium", ...(timeZone ? { timeZone } : {}) });
  } catch {
    date = format.dateTime(at, { dateStyle: "medium" });
  }
  return tf("pos.customer.pointsExpiry", "Points expire {date}", { date });
}

export interface CustomerRowProps {
  customer: POSCustomer | null;
  /** The typed text (the till keeps it: it clears it when the popover closes and names a new customer from it). */
  query: string;
  onQueryChange: (query: string) => void;
  /** The popover under the row is open: the results, or the create form. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** `search`: the results; `create`: the form (`createForm`). */
  mode: "search" | "create";
  onSelect: (customer: POSCustomer) => void;
  onWalkIn: () => void;
  /** "+ Create "abc"" and the + New button: the create form, with the typed text as the name when there is one. */
  onCreate: (name: string) => void;
  /** The ✕ on a chosen customer. */
  onClear: () => void;
  /** The create form (kit fields, its Save): the till owns its state and its write. */
  createForm: React.ReactNode;
  fp: (amount: number) => string;
  isOffline: boolean;
  offlineCustomers?: readonly POSCustomer[] | null;
  reportReachable?: () => void;
  reportUnreachable?: () => void;
  /** Their tax exemption holds: "· tax-exempt". */
  taxExempt: boolean;
  /** "Tax exemption ended {date}", when it has. */
  exemptionEndedNote?: string | null;
  timeZone?: string;
  /** F2 puts the focus here: the search while the sale has no customer, the ✕ once it has. */
  focusRef: React.MutableRefObject<HTMLElement | null>;
  /** The sale cannot change its customer (a quotation's). */
  locked?: boolean;
}

/**
 * The customer row (COUNTER-2 §4.2): one always-visible 48 px row at the top of the cart that replaces the "Add customer"
 * button. Resting, it says "Walk-in customer" (today's default, no tap needed). Typing, F2 or focusing it searches the
 * customers (the till's own search, online or the saved snapshot) and the results open under it: "Walk-in (no details)" first,
 * at most six matches then "Show more", and "+ Create "<typed>"" last. "+ New" at its end opens the create form, a popover on
 * the row with no scrim (CU3), so the cart stays in sight. Once a customer is chosen the row is theirs: a coloured avatar, the
 * name and badges, what they owe or that they are tax-exempt, and a ✕ to take them off.
 */
export function CustomerRow(props: CustomerRowProps) {
  const { customer, query, onQueryChange, open, onOpenChange, mode, onSelect, onWalkIn, onCreate, onClear, createForm, fp, isOffline, offlineCustomers, reportReachable, reportUnreachable, taxExempt, exemptionEndedNote, timeZone, focusRef, locked = false } = props;
  const t = useTranslations();
  const tp = useTranslations("pos");
  const tf = useFallbackTranslator(t);
  const rowRef = React.useRef<HTMLDivElement>(null);
  const expiryTitle = usePointsExpiryTitle(customer, timeZone);
  const listId = React.useId();
  // The results are a chunk of their own; the focus stays in the input, which hands its keys to the list while it is there.
  const keysRef: CustomerResultsKeys = React.useRef(null);
  const [activeId, setActiveId] = React.useState<string | undefined>(undefined);

  if (customer) {
    const owes = customer.due && customer.due > 0 ? tp("customer.owes", { amount: fp(customer.due) }) : null;
    const detail = [owes, taxExempt ? tp("tax.exempt") : exemptionEndedNote].filter(Boolean).join(" · ");
    return (
      <div className="flex h-12 items-center gap-2 rounded-full bg-action-soft ps-2 pe-1" title={expiryTitle ?? undefined} data-customer-row="chosen">
        <Avatar className="size-8">
          <AvatarFallback seed={customer.name}>{initialsOf(customer.name)}</AvatarFallback>
        </Avatar>
        <span className="min-w-0 truncate text-body font-semibold">{customer.name}</span>
        {/* CRM D2: the tier and the group, the group's badge saying what its prices do. */}
        <CustomerBadges
          size="xs"
          tier={customer.tier}
          group={
            customer.groupId && customer.groupName
              ? {
                  name:
                    (customer.groupDiscountPercent ?? 0) > 0
                      ? tf("pos.customer.groupDiscountBadge", "{group} −{percent}%", { group: customer.groupName, percent: customer.groupDiscountPercent ?? 0 })
                      : tf("pos.customer.groupPriceBadge", "{group} price", { group: customer.groupName }),
                  colour: customer.groupColour ?? null,
                }
              : null
          }
          groupTitle={tf("pos.customer.groupPricingHint", "This customer's group prices the sale")}
        />
        {detail ? <span className="min-w-0 truncate text-small text-ink-2">· {detail}</span> : null}
        <Button ref={(node) => { focusRef.current = node; }} type="button" variant="quiet" size="icon" className="relative ms-auto size-11 shrink-0 rounded-full hover:bg-status-danger-soft hover:text-status-danger-ink" onClick={onClear} aria-label={t("common.remove")} title={t("common.remove")} data-customer-clear="">
          <X aria-hidden className="size-5" />
        </Button>
      </div>
    );
  }

  const searching = open && mode === "search";
  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!searching) return;
    if (event.key === "Escape") onOpenChange(false);
    else keysRef.current?.(event);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) onOpenChange(false);
      }}
    >
      <PopoverAnchor asChild>
        <div ref={rowRef} className="flex h-12 items-center gap-2" data-customer-row="search">
          <div className="relative min-w-0 flex-1">
            <UserRound aria-hidden className="pointer-events-none absolute start-4 top-1/2 size-5 -translate-y-1/2 text-ink-2" />
            <Input
              ref={(node) => {
                focusRef.current = node;
              }}
              role="combobox"
              aria-expanded={searching}
              aria-controls={searching ? listId : undefined}
              aria-activedescendant={searching ? activeId : undefined}
              aria-autocomplete="list"
              aria-label={tp("customer.addCustomer")}
              value={query}
              disabled={locked}
              placeholder={tf("pos.till2.walkInCustomer", "Walk-in customer")}
              onFocus={() => {
                if (!open) onOpenChange(true);
              }}
              onChange={(event) => {
                onQueryChange(event.target.value);
                if (!open) onOpenChange(true);
              }}
              onKeyDown={onInputKeyDown}
              className="h-12 rounded-full ps-11 pe-14 placeholder:text-ink-2"
              data-customer-input=""
            />
            {/* F2 puts the cursor here, so its hint sits on the field (not on + New, which it does not press). */}
            {query ? null : <kbd aria-hidden className="pointer-events-none absolute end-4 top-1/2 hidden -translate-y-1/2 rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-micro text-ink-2 pointer-fine:inline-block">F2</kbd>}
          </div>
          <Button type="button" variant="secondary" disabled={locked} onClick={() => onCreate("")} className="h-12 shrink-0 rounded-full px-5" data-add-customer="">
            <Plus aria-hidden className="size-4" />
            {tf("pos.till2.newCustomer", "New")}
          </Button>
        </div>
      </PopoverAnchor>
      {/* No scrim, under the row, as wide as it: the cart stays in sight. The input keeps focus (it is the combobox). */}
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={4}
        aria-label={tp("customer.addCustomer")}
        data-customer-popover=""
        className={cn("flex max-h-[min(28rem,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) flex-col overflow-hidden rounded-panel p-0 shadow-e2")}
        onOpenAutoFocus={(event) => {
          if (mode === "search") event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (rowRef.current?.contains(event.target as Node)) event.preventDefault();
        }}
      >
        {mode === "create" ? (
          createForm
        ) : (
          <CustomerResults
            query={query}
            isOffline={isOffline}
            offlineCustomers={offlineCustomers}
            reportReachable={reportReachable}
            reportUnreachable={reportUnreachable}
            listId={listId}
            fp={fp}
            onSelect={onSelect}
            onWalkIn={onWalkIn}
            onCreate={onCreate}
            keysRef={keysRef}
            onActive={setActiveId}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

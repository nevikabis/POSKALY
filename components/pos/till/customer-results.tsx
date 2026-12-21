"use client";

import { IconTile } from "@/components/common/icon-tile";
import * as React from "react";
import { useTranslations } from "next-intl";
import { Plus } from "@/components/icons/i/plus";
import { UserRound } from "@/components/icons/i/user-round";
import { CustomerBadges } from "@/components/customers/customer-badges";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { useCustomerSearch } from "@/components/pos/use-customer-search";
import { initialsOf } from "@/components/pos/till/product-picture";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { POSCustomer } from "@/lib/pos/pos-types";

/** How many matches the results list shows before "Show more". */
const RESULTS_SHOWN = 6;

/** What the row's input hands this list: its arrow and Enter keys (the focus never leaves the input). */
export type CustomerResultsKeys = React.MutableRefObject<((event: React.KeyboardEvent<HTMLInputElement>) => void) | null>;

export interface CustomerResultsProps {
  query: string;
  isOffline: boolean;
  offlineCustomers?: readonly POSCustomer[] | null;
  reportReachable?: () => void;
  reportUnreachable?: () => void;
  /** The list's id and the prefix of its options' ids (`aria-activedescendant` on the input names one). */
  listId: string;
  fp: (amount: number) => string;
  onSelect: (customer: POSCustomer) => void;
  onWalkIn: () => void;
  onCreate: (name: string) => void;
  /** The input's key handler lives here while the list is mounted. */
  keysRef: CustomerResultsKeys;
  /** The highlighted option's id for the input's `aria-activedescendant` (undefined: none). */
  onActive: (optionId: string | undefined) => void;
  /** "Walk-in (no details)" first; false where a Walk-in card of its own sits above (Aisle's customer panel). */
  walkIn?: boolean;
}

/**
 * The customer row's results (COUNTER-2 §4.2), drawn when the row's popover first opens: "Walk-in
 * (no details)" first, at most six matches then "Show more", and "+ Create "<typed>"" last. The focus stays in the row's input (it is
 * the combobox): the arrows move the highlighted option, Enter chooses it. The search itself (the server, or the saved customers
 * offline) is this part's.
 */
export function CustomerResults({ query, isOffline, offlineCustomers, reportReachable, reportUnreachable, listId, fp, onSelect, onWalkIn, onCreate, keysRef, onActive, walkIn = true }: CustomerResultsProps) {
  const t = useTranslations();
  const tp = useTranslations("pos");
  const tf = useFallbackTranslator(t);
  const results = useCustomerSearch({ query, isOffline, offlineCustomers, reportReachable, reportUnreachable });
  // "Show more" opens the rest of this text's matches; a new text starts the list from its top again.
  const [expandedFor, setExpandedFor] = React.useState<string | null>(null);
  const showAll = expandedFor === query;
  const typed = query.trim();
  const shown = showAll ? results : results.slice(0, RESULTS_SHOWN);

  // The highlighted option belongs to the text it was moved in: a new text starts with none.
  const [highlight, setHighlight] = React.useState<{ query: string; index: number }>({ query, index: -1 });
  const active = highlight.query === query ? highlight.index : -1;
  const optionRuns: Array<() => void> = [];
  const optionId = (index: number) => `${listId}-option-${index}`;
  /** The next option, in the order it is drawn: its id, whether it is the highlighted one, and what choosing it does. */
  const option = (run: () => void) => {
    const index = optionRuns.length;
    optionRuns.push(run);
    return { id: optionId(index), role: "option" as const, tabIndex: -1, "aria-selected": index === active, onClick: run, "data-active": index === active ? "" : undefined };
  };

  // The key handler reads the latest options and highlight without being made again.
  const latest = React.useRef({ query, active, runs: optionRuns, optionId });
  React.useEffect(() => {
    latest.current = { query, active, runs: optionRuns, optionId };
  });
  React.useEffect(() => {
    keysRef.current = (event) => {
      const { query: text, active: at, runs, optionId: idOf } = latest.current;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (runs.length === 0) return;
        const next = event.key === "ArrowDown" ? Math.min(runs.length - 1, at + 1) : Math.max(0, at - 1);
        setHighlight({ query: text, index: next });
        onActive(idOf(next));
      } else if (event.key === "Enter" && at >= 0) {
        event.preventDefault();
        runs[at]?.();
      }
    };
    return () => {
      keysRef.current = null;
      onActive(undefined);
    };
  }, [keysRef, onActive]);
  // A new text clears the input's highlight too.
  React.useEffect(() => onActive(undefined), [query, onActive]);
  React.useEffect(() => {
    if (active >= 0) document.getElementById(optionId(active))?.scrollIntoView?.({ block: "nearest" });
    // `optionId` is built from the list's id, which does not change.
  }, [active]);

  return (
    // A press on an option must not take the focus from the input (it stays the combobox).
    <div id={listId} role="listbox" aria-label={tp("customer.addCustomer")} className="min-h-0 overflow-y-auto overscroll-contain py-1" onMouseDown={(event) => event.preventDefault()} data-customer-results="">
      {walkIn ? (
        <Button type="button" variant={null} size={null} {...option(onWalkIn)} className="flex h-14 w-full justify-start gap-3 rounded-none px-4 text-start font-normal hover:bg-muted data-active:bg-muted" data-customer-walk-in="">
          <IconTile icon={<UserRound />} size="sm" shape="round" />
          <span className="text-body font-semibold">{tf("pos.till2.walkInNoDetails", "Walk-in (no details)")}</span>
        </Button>
      ) : null}
      {typed.length >= 2 && results.length === 0 ? (
        <p role="none" className="px-4 py-3 text-small text-ink-2">
          {tf("pos.till2.noCustomerMatch", "No customer matches “{text}”", { text: typed })}
        </p>
      ) : null}
      {typed.length < 2 ? (
        <p role="none" className="px-4 py-3 text-small text-ink-2">
          {isOffline ? tp("customer.searchHintOffline") : tp("customer.searchHint")}
        </p>
      ) : null}
      {isOffline && typed.length >= 2 ? (
        <p role="none" className="px-4 pb-1 text-caption text-ink-2">
          {tf("pos.till2.searchingSaved", "Searching saved customers")}
        </p>
      ) : null}
      {shown.map((row) => (
        <Button key={row._id} type="button" variant={null} size={null} {...option(() => onSelect(row))} className="flex h-14 w-full justify-start gap-3 rounded-none px-4 text-start font-normal hover:bg-muted data-active:bg-muted" data-customer-result={row.name}>
          <Avatar className="size-8">
            <AvatarFallback seed={row.name}>{initialsOf(row.name)}</AvatarFallback>
          </Avatar>
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-body font-semibold">{row.name}</span>
              <CustomerBadges size="xs" tier={row.tier} group={row.groupName ? { name: row.groupName, colour: row.groupColour ?? null } : null} />
            </span>
            <span className="block truncate text-caption text-ink-2">{row.phone || row.email}</span>
          </span>
          {row.due && row.due > 0 ? <span className="shrink-0 text-caption text-status-warning-ink">{tp("customer.owes", { amount: fp(row.due) })}</span> : null}
        </Button>
      ))}
      {!showAll && results.length > RESULTS_SHOWN ? (
        <Button type="button" variant="quiet" {...option(() => setExpandedFor(query))} className="mx-2 my-1 h-11 w-[calc(100%-1rem)] justify-start rounded-full px-3 text-action-ink data-active:bg-muted">
          {tf("pos.till2.showMore", "Show more")}
        </Button>
      ) : null}
      {typed.length >= 2 ? (
        <Button type="button" variant={null} size={null} {...option(() => onCreate(typed))} className="flex h-14 w-full justify-start gap-3 rounded-none border-t border-border px-4 text-start font-normal text-action-ink hover:bg-muted data-active:bg-muted" data-customer-create="">
          <IconTile icon={<Plus />} size="sm" shape="round" />
          <span className="min-w-0 truncate text-body font-semibold">{tf("pos.till2.createNamed", "Create “{text}”", { text: typed })}</span>
        </Button>
      ) : null}
    </div>
  );
}

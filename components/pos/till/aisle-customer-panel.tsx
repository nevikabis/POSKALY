"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { IconTile } from "@/components/common/icon-tile";
import { Footprints } from "@/components/icons/i/footprints";
import { Plus } from "@/components/icons/i/plus";
import { Search } from "@/components/icons/i/search";
import { UserPlus } from "@/components/icons/i/user-plus";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  CustomerResults,
  type CustomerResultsKeys,
} from "@/components/pos/till/customer-results";
import type { POSCustomer } from "@/lib/pos/pos-types";
import { cn } from "@/lib/utils";

export interface AisleCustomerPanelProps {
  /** The typed text (the till's, as the customer row's). */
  query: string;
  onQueryChange: (query: string) => void;
  /** `search`: Existing Customer; `create`: Create New (`createForm`). */
  mode: "search" | "create";
  onModeChange: (mode: "search" | "create") => void;
  onSelect: (customer: POSCustomer) => void;
  onWalkIn: () => void;
  /** "+ Create "abc"" under the results: the create form, the typed text as the name. */
  onCreate: (name: string) => void;
  /** The create form's fields and its Save (the till owns its state and its write). */
  createForm: React.ReactNode;
  fp: (amount: number) => string;
  isOffline: boolean;
  offlineCustomers?: readonly POSCustomer[] | null;
  reportReachable?: () => void;
  reportUnreachable?: () => void;
  /** F2 puts the cursor in the search. */
  focusRef: React.MutableRefObject<HTMLElement | null>;
}

/**
 * Aisle's customer panel, as Aisle first had it: open in the cart's column while the sale has no customer, so the cashier sees
 * who the sale can be for without a tap. Walk-in first, then Existing Customer (a search, the customer row's own results) or
 * Create New (the till's form). It takes no focus of its own: the scan field keeps it until F2 or a tap.
 */
export function AisleCustomerPanel(props: AisleCustomerPanelProps) {
  const {
    query,
    onQueryChange,
    mode,
    onModeChange,
    onSelect,
    onWalkIn,
    onCreate,
    createForm,
    fp,
    isOffline,
    offlineCustomers,
    reportReachable,
    reportUnreachable,
    focusRef,
  } = props;
  const t = useTranslations();
  const tp = useTranslations("pos");
  const listId = React.useId();
  const keysRef: CustomerResultsKeys = React.useRef(null);
  const [activeId, setActiveId] = React.useState<string | undefined>(undefined);

  return (
    <section
      aria-label={tp("customer.addCustomer")}
      className="flex min-h-0 flex-col overflow-hidden rounded-panel border border-border bg-popover shadow-e1"
      data-aisle-customer-panel=""
    >
      <div className="flex shrink-0 items-center gap-3 border-b border-border p-4">
        <IconTile icon={<UserPlus />} />
        <div className="min-w-0">
          <h3 className="text-title-3">{tp("customer.addCustomer")}</h3>
          <p className="text-small text-ink-2">
            {tp("customer.addCustomerDesc")}
          </p>
        </div>
      </div>

      <div className="shrink-0 px-4 pt-3">
        <button
          type="button"
          onClick={onWalkIn}
          className="flex w-full items-center gap-3 rounded-xl border-2 border-dashed border-action/40 p-3 text-start transition-colors hover:border-action hover:bg-action-soft"
          data-customer-walk-in="panel"
        >
          <IconTile icon={<Footprints />} />
          <span className="min-w-0">
            <span className="block text-body font-semibold">
              {tp("customer.walkIn")}
            </span>
            <span className="block text-caption text-ink-2">
              {tp("customer.walkInDesc")}
            </span>
          </span>
        </button>
      </div>

      <div role="tablist" className="flex shrink-0 gap-1 px-4 pt-3">
        {(["search", "create"] as const).map((each) => (
          <Button
            key={each}
            type="button"
            role="tab"
            aria-selected={mode === each}
            variant={mode === each ? "primary" : "quiet"}
            onClick={() => onModeChange(each)}
            className="h-10 flex-1 rounded-full"
          >
            {each === "search" ? <Search aria-hidden /> : <Plus aria-hidden />}
            {each === "search"
              ? tp("customer.existingCustomer")
              : tp("customer.createNew")}
          </Button>
        ))}
      </div>

      {mode === "create" ? (
        <div className="flex min-h-0 flex-1 flex-col pt-1">{createForm}</div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="shrink-0 px-4 pt-3">
            <div className="relative">
              <Search
                aria-hidden
                className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-2"
              />
              <Input
                ref={(node) => {
                  focusRef.current = node;
                }}
                role="combobox"
                aria-expanded
                aria-controls={listId}
                aria-activedescendant={activeId}
                aria-autocomplete="list"
                aria-label={tp("customer.addCustomer")}
                value={query}
                placeholder={tp("customer.searchPlaceholder")}
                onChange={(event) => onQueryChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && query) onQueryChange("");
                  else keysRef.current?.(event);
                }}
                className="h-11 rounded-xl border-0 bg-muted/60 ps-10 pe-10 focus-visible:bg-background"
                data-customer-input="panel"
              />
              {query ? (
                <Button
                  type="button"
                  variant="quiet"
                  size="icon"
                  className="absolute end-1.5 top-1/2 size-8 -translate-y-1/2 rounded-full"
                  onClick={() => onQueryChange("")}
                  aria-label={t("common.clear")}
                >
                  <X aria-hidden className="size-4" />
                </Button>
              ) : null}
            </div>
          </div>
          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col pb-2",
              query.trim().length < 2 &&
                "items-center justify-center text-center",
            )}
          >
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
              walkIn={false}
            />
          </div>
        </div>
      )}
    </section>
  );
}

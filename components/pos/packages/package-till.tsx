"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { BadgeCheck } from "@/components/icons/i/badge-check";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { Button, PlainButton } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { registerTillExtension, type TillExtensionContext } from "@/components/pos/till-extensions";
import { dontUsePackage, packagesCovering, packageUseOf, reloadPackages, reportPackageLines, setPackageCustomer, markPackageUse, usePackageState, type PackageCartLine } from "./package-store";

/**
 * CG3 W3-T6 (SV27, G13.1): packages and memberships at the web till, registered through the till's extension seam
 * (`registerTillExtension`; `pos-extensions.ts` imports this file: join note).
 *
 * - **The chip.** A customer who holds plans gets a chip under their name in the cart's toolbar, "2 packages · member"
 *   (`BadgeCheck`), that opens the Sheet 480 "Packages and memberships": each plan with what is left ("6 of 10 left"), when it
 *   ends and the items it covers; the cart's lines the plans cover, each with the package to use (the one ending first, a
 *   switch for the other). No plans, no chip. A read that fails says "Could not load packages" with Retry.
 * - **A line.** `PackageLineUse` is the cart line's own link (one call site in the cart): "Use package" on a covered line;
 *   once used, the price struck, "Package · 5 left after this sale" and "Don't use package". `packageLinePatch` is what the sale
 *   builder reads (`packageUseOf(lineId)`): the line carries the package's id and sells at 0; the use is taken when the sale
 *   completes. Offline the link is disabled, "Needs a connection", and the sale completes at the normal price.
 * - **The cart bridge.** `usePackageCartBridge(customer, lines, isOffline)` tells the module who is attached and what is in the
 *   cart (one call site in the terminal).
 */

let sheetOpen = false;
const sheetListeners = new Set<() => void>();
const openSheet = (open: boolean) => {
  sheetOpen = open;
  for (const listener of sheetListeners) listener();
};
const useSheetOpen = () =>
  useSyncExternalStore(
    (listener) => {
      sheetListeners.add(listener);
      return () => sheetListeners.delete(listener);
    },
    () => sheetOpen,
    () => false,
  );

/** The terminal's one call: who is attached, what is in the cart, whether the till is offline. */
export function usePackageCartBridge(customerId: string | null, lines: ReadonlyArray<{ id: string; productId: string; variantId?: string | null; name: string; quantity: number }>, isOffline: boolean): void {
  useEffect(() => {
    setPackageCustomer(customerId, isOffline);
  }, [customerId, isOffline]);
  const shape = lines.map((line) => `${line.id}:${line.productId}:${line.variantId ?? ""}:${line.quantity}`).join("|");
  useEffect(() => {
    reportPackageLines(lines.map((line): PackageCartLine => ({ id: line.id, productId: line.productId, variantId: line.variantId ?? null, name: line.name, quantity: line.quantity })));
    // `shape` stands for the lines' content: the array itself changes identity on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape]);
}

/** What a sale line carries to the server: the package it uses, or nothing. */
export function packageLinePatch(lineId: string): { packageUse: { packageId: string } } | null {
  const packageId = packageUseOf(lineId);
  return packageId ? { packageUse: { packageId } } : null;
}

export { packageUseOf, packagesSpent } from "./package-store";

function chipText(state: ReturnType<typeof usePackageState>, say: (key: string, fallback: string, values?: Record<string, string | number>) => string): string {
  const packages = state.holdings.filter((holding) => holding.kind === "package").length;
  const member = state.holdings.some((holding) => holding.kind === "membership");
  const parts: string[] = [];
  if (packages > 0) parts.push(say("cg3Memberships.till.packages", "{n, plural, one {# package} other {# packages}}", { n: packages }));
  if (member) parts.push(say("cg3Memberships.till.member", "member"));
  return parts.join(" · ");
}

function PackagesToolbar(_context: TillExtensionContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  const state = usePackageState();
  if (!state.customerId || state.holdings.length === 0) return null;
  return (
    <Button type="button" variant="ghost" size="sm" className="gap-1.5 text-ink-2" onClick={() => openSheet(true)} data-testid="till-packages-chip">
      <BadgeCheck className="size-3.5" aria-hidden />
      {chipText(state, tSafe)}
    </Button>
  );
}

function PackagesHost(_context: TillExtensionContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  const state = usePackageState();
  const open = useSheetOpen();
  const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
  return (
    <Sheet open={open} onOpenChange={openSheet}>
      <SheetContent side="right" className="w-full sm:max-w-[480px]" data-testid="till-packages-sheet">
        <SheetHeader>
          <SheetTitle>{tSafe("cg3Memberships.till.sheetTitle", "Packages and memberships")}</SheetTitle>
          <SheetDescription>{tSafe("cg3Memberships.till.sheetHelp", "Use a package on a line of this sale. Member prices apply by themselves.")}</SheetDescription>
        </SheetHeader>
        <div className="space-y-4 overflow-y-auto px-4 pb-6">
          {state.status === "loading" ? (
            <div className="space-y-2" aria-busy="true">
              {[0, 1, 2].map((row) => (
                <Skeleton key={row} className="h-14 w-full" />
              ))}
            </div>
          ) : state.status === "error" ? (
            <div className="flex flex-col items-center gap-3 py-8 text-center" role="alert">
              <CircleAlert className="size-6 text-status-danger-ink" aria-hidden />
              <p className="text-small text-ink-2">{tSafe("cg3Memberships.till.loadFailed", "Could not load packages")}</p>
              <Button type="button" variant="outline" size="sm" onClick={reloadPackages}>
                {tSafe("cg3Memberships.retry", "Try again")}
              </Button>
            </div>
          ) : (
            <>
              <ul className="divide-y divide-border rounded-card border border-border">
                {state.holdings.map((holding) => (
                  <li key={holding.id} className="space-y-0.5 px-4 py-3">
                    <p className="text-body font-medium text-ink">{holding.planName}</p>
                    <p className="text-small text-ink-2">
                      {holding.kind === "package" ? `${tSafe("cg3Memberships.till.leftOf", "{left} of {total} left", { left: holding.left, total: holding.total })} · ` : ""}
                      {holding.endsOn ? tSafe("cg3Memberships.endsOn", "Ends {date}", { date: day.format(new Date(`${holding.endsOn}T00:00:00`)) }) : tSafe("cg3Memberships.never", "Never expires")}
                    </p>
                    {holding.items.length > 0 ? <p className="text-caption text-ink-3">{holding.items.map((item) => `${item.left} × ${item.name}`).join(", ")}</p> : null}
                  </li>
                ))}
              </ul>
              {state.lines.some((line) => packagesCovering(line.id).length > 0 || packageUseOf(line.id)) ? (
                <div className="space-y-2">
                  {state.lines
                    .filter((line) => packagesCovering(line.id).length > 0 || packageUseOf(line.id))
                    .map((line) => {
                      const used = state.uses[line.id];
                      const options = packagesCovering(line.id);
                      return (
                        <div key={line.id} className="flex items-center justify-between gap-3 rounded-control border border-border px-3 py-2">
                          <span className="min-w-0 truncate text-small text-ink">{line.name}</span>
                          {used ? (
                            <span className="flex items-center gap-2">
                              {options.length > 1 ? (
                                <select
                                  aria-label={tSafe("cg3Memberships.till.switch", "Package to use")}
                                  className="h-8 rounded-control border border-border bg-card px-2 text-small"
                                  value={used.packageId}
                                  onChange={(event) => markPackageUse(line.id, event.target.value)}
                                >
                                  {[...state.holdings.filter((holding) => holding.id === used.packageId), ...options.filter((holding) => holding.id !== used.packageId)].map((holding) => (
                                    <option key={holding.id} value={holding.id}>
                                      {holding.planName}
                                    </option>
                                  ))}
                                </select>
                              ) : null}
                              <Button type="button" variant="ghost" size="sm" onClick={() => dontUsePackage(line.id)}>
                                {tSafe("cg3Memberships.till.dontUse", "Don't use package")}
                              </Button>
                            </span>
                          ) : (
                            <Button type="button" variant="outline" size="sm" disabled={state.offline} onClick={() => markPackageUse(line.id)}>
                              {state.offline ? tSafe("cg3Memberships.till.needsConnection", "Needs a connection") : tSafe("cg3Memberships.till.use", "Use package")}
                            </Button>
                          )}
                        </div>
                      );
                    })}
                </div>
              ) : null}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/**
 * The cart line's own part (one call site in the cart's line): the "Use package" link on a covered line, or what using it
 * does. `price` is the line's unit price as the cart shows it, struck while the package is used.
 */
export function PackageLineUse({ line, price }: { line: PackageCartLine; price?: string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const state = usePackageState();
  const used = state.uses[line.id];
  const covering = packagesCovering(line.id);
  if (used) {
    return (
      <span className="flex flex-wrap items-center gap-x-2 text-caption text-ink-2" data-testid="till-package-used">
        {price ? <s className="text-ink-3">{price}</s> : null}
        <span className="inline-flex items-center gap-1">
          <BadgeCheck className="size-3" aria-hidden />
          {tSafe("cg3Memberships.till.usedLine", "Package · {n} left after this sale", { n: used.leftAfter })}
        </span>
        <PlainButton type="button" className="underline underline-offset-2" onClick={() => dontUsePackage(line.id)}>
          {tSafe("cg3Memberships.till.dontUse", "Don't use package")}
        </PlainButton>
      </span>
    );
  }
  if (covering.length === 0) return null;
  if (state.offline) {
    return <span className="text-caption text-ink-3">{tSafe("cg3Memberships.till.needsConnection", "Needs a connection")}</span>;
  }
  return (
    <PlainButton type="button" className="text-caption font-medium text-action-ink underline underline-offset-2" onClick={() => markPackageUse(line.id)} data-testid="till-package-use">
      {tSafe("cg3Memberships.till.use", "Use package")}
    </PlainButton>
  );
}

registerTillExtension({ name: "packages", toolbar: PackagesToolbar, host: PackagesHost });

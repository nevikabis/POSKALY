"use client";

import { useSyncExternalStore } from "react";
import { pickPackage, type HeldPackageLike } from "@/lib/memberships/membership-rules";
import { customerHoldings, type CustomerHolding } from "@/lib/memberships/memberships-client";

/**
 * CG3 W3-T6 (SV27, G13.1): the till's one place for packages and memberships. It holds the attached customer's live holdings
 * (read when the customer changes, `GET /api/customers/:id/memberships`), the cart's lines as the cart reports them, and
 * which lines the cashier has marked "Use package". The mark rides with the sale: `packageUseOf(lineId)` is the package's id the
 * sale line carries (`packageUse` on the line; the server takes the use when the sale completes, once per sale line, and the
 * line sells at 0). Offline nothing is read and nothing can be marked ("Needs a connection"). Not persisted: a reload starts
 * clean, as the cart's own draft does.
 */

export interface PackageCartLine {
  id: string;
  productId: string;
  variantId?: string | null;
  name: string;
  quantity: number;
}

export interface PackageUse {
  packageId: string;
  packageName: string;
  /** What is left in the item after this sale's use. */
  leftAfter: number;
}

interface State {
  customerId: string | null;
  status: "idle" | "loading" | "error" | "ready";
  holdings: CustomerHolding[];
  lines: PackageCartLine[];
  uses: Record<string, PackageUse>;
  offline: boolean;
}

let state: State = { customerId: null, status: "idle", holdings: [], lines: [], uses: {}, offline: false };
const listeners = new Set<() => void>();
let requestSeed = 0;

function set(next: Partial<State>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

const today = () => new Date().toLocaleDateString("en-CA");

const likeOf = (holding: CustomerHolding): HeldPackageLike => ({ id: holding.id, status: holding.status as HeldPackageLike["status"], startsOn: holding.startsOn, endsOn: holding.endsOn, items: holding.items });

/** The held package a line would use: it covers the line's item with enough left, and ends first. */
export function coveringPackageFor(line: PackageCartLine, holdings: readonly CustomerHolding[], skip: ReadonlySet<string> = new Set()): CustomerHolding | null {
  const packages = holdings.filter((holding) => holding.kind === "package" && !skip.has(holding.id));
  const picked = pickPackage(packages.map(likeOf), { productId: line.productId, variantId: line.variantId ?? null }, Math.max(1, Math.round(line.quantity)), today());
  return picked ? (packages.find((holding) => holding.id === picked.id) ?? null) : null;
}

/** What is left in the covered item after a line's use. */
function leftAfterFor(holding: CustomerHolding, line: PackageCartLine): number {
  const item = holding.items.find((entry) => entry.productId === line.productId && (entry.variantId === null || entry.variantId === (line.variantId ?? null)));
  return Math.max(0, (item?.left ?? 0) - Math.max(1, Math.round(line.quantity)));
}

/** The customer the till has attached: reads their holdings (nothing for a walk-in). */
export function setPackageCustomer(customerId: string | null, offline: boolean): void {
  if (customerId === state.customerId && offline === state.offline && state.status !== "error") return;
  if (!customerId) {
    set({ customerId, offline, status: "idle", holdings: [], uses: {} });
    return;
  }
  if (offline) {
    // Offline: what was read stays on screen (Use package is disabled), nothing is marked, nothing new is read.
    set({ customerId, offline, uses: {}, ...(customerId === state.customerId ? {} : { status: "idle" as const, holdings: [] }) });
    return;
  }
  const request = (requestSeed += 1);
  set({ customerId, offline, status: "loading", holdings: [], uses: {} });
  customerHoldings(customerId)
    .then((answer) => request === requestSeed && set({ status: "ready", holdings: Array.isArray(answer?.holdings) ? answer.holdings : [] }))
    .catch(() => request === requestSeed && set({ status: "error", holdings: [] }));
}

export function reloadPackages(): void {
  const { customerId, offline } = state;
  state = { ...state, customerId: null };
  setPackageCustomer(customerId, offline);
}

/** The cart's lines, as they are now: a mark on a line that left the cart, or no longer fits its package, goes. */
export function reportPackageLines(lines: PackageCartLine[]): void {
  const uses: Record<string, PackageUse> = {};
  for (const line of lines) {
    const use = state.uses[line.id];
    const holding = use ? state.holdings.find((entry) => entry.id === use.packageId) : undefined;
    if (use && holding && coveringPackageFor(line, [holding])) uses[line.id] = { ...use, leftAfter: leftAfterFor(holding, line) };
  }
  const same = lines.length === state.lines.length && lines.every((line, index) => line.id === state.lines[index]?.id && line.quantity === state.lines[index]?.quantity && line.productId === state.lines[index]?.productId);
  const sameUses = JSON.stringify(uses) === JSON.stringify(state.uses);
  if (same && sameUses) return;
  // TILL speed (owner, 26 Nov): the marks keep their identity while they stand, so the terminal (which reads only them,
  // `usePackageUses`) is not drawn a second time for every line added.
  set({ lines, uses: sameUses ? state.uses : uses });
}

/** Holdings with what the other lines already marked taken out of them, so one last visit is not offered twice. */
function holdingsLeftFor(lineId: string): CustomerHolding[] {
  return state.holdings.map((holding) => {
    const taken = state.lines.filter((other) => other.id !== lineId && state.uses[other.id]?.packageId === holding.id);
    if (taken.length === 0) return holding;
    const items = holding.items.map((item) => {
      const used = taken.filter((other) => other.productId === item.productId && (item.variantId === null || item.variantId === (other.variantId ?? null))).reduce((sum, other) => sum + Math.max(1, Math.round(other.quantity)), 0);
      return used > 0 ? { ...item, used: item.used + used, left: Math.max(0, item.left - used) } : item;
    });
    return { ...holding, items };
  });
}

/** Marks a line "Use package": the one named, or the package ending first that covers it. */
export function markPackageUse(lineId: string, packageId?: string): boolean {
  if (state.offline) return false;
  const line = state.lines.find((entry) => entry.id === lineId);
  if (!line) return false;
  const available = holdingsLeftFor(lineId);
  const holding = packageId ? available.find((entry) => entry.id === packageId) : coveringPackageFor(line, available);
  if (!holding || !coveringPackageFor(line, [holding])) return false;
  set({ uses: { ...state.uses, [lineId]: { packageId: holding.id, packageName: holding.planName, leftAfter: leftAfterFor(holding, line) } } });
  return true;
}

/** The packages that could cover a line now, the one that would be used first at the top (the sheet's switcher). */
export function packagesCovering(lineId: string): CustomerHolding[] {
  const line = state.lines.find((entry) => entry.id === lineId);
  if (!line) return [];
  const available = holdingsLeftFor(lineId);
  const chosen: CustomerHolding[] = [];
  for (let turn = 0; turn < available.length; turn += 1) {
    const next = coveringPackageFor(line, available, new Set(chosen.map((entry) => entry.id)));
    if (!next) break;
    chosen.push(next);
  }
  return chosen;
}

export function dontUsePackage(lineId: string): void {
  if (!(lineId in state.uses)) return;
  const { [lineId]: _removed, ...rest } = state.uses;
  void _removed;
  set({ uses: rest });
}

/** The package id a sale line carries; null: none (the sale builder sends `packageUse` and sells the line at 0). */
export function packageUseOf(lineId: string): string | null {
  return state.uses[lineId]?.packageId ?? null;
}

/** After a sale: the marks are spent, the holdings are read again. */
export function packagesSpent(): void {
  set({ uses: {} });
  reloadPackages();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function usePackageState(): State {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

/** TILL speed (owner, 26 Nov): the "Use package" marks alone: a change to the cart's lines does not draw the reader again. */
export function usePackageUses(): State["uses"] {
  return useSyncExternalStore(subscribe, () => state.uses, () => state.uses);
}

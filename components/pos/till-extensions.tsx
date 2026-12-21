"use client";

import type { ComponentType } from "react";
import type { POSCartItem, POSCustomer, POSProduct, POSSettings, POSVariant } from "@/lib/pos/pos-types";

/**
 * What a module adds to the till beyond tenders, receipt lines and refund
 * hooks (L1): a button in the cart's toolbar (the gift card balance check), a
 * component the terminal keeps mounted (the dialogs those open), and a
 * handler for products of a kind the grid must not simply add (a gift card's
 * amount is chosen at the counter). Registered from a module listed in
 * components/pos/pos-extensions.ts.
 */
export interface TillExtensionContext {
  settings: POSSettings;
  customer: POSCustomer | null;
  isOffline: boolean;
  fp: (amount: number) => string;
  currency: string;
  /** G2: where the till stands (a customer's due paid at the counter goes into this drawer). */
  registerId: string;
  branchId: string;
  /** The open register session, or null when the drawer is closed. */
  registerSessionId: string | null;
  /** Put the customer back after a change to their balances (null: none attached). */
  onCustomerChange: (customer: POSCustomer | null) => void;
  /** Re-read the register's X totals (after money moved through the drawer). */
  refreshRegister: () => void;
  /** BT port wave 2 (auto parts): put a catalogue item in the sale as a tap on its card does; false when the till lacks it. */
  addProductById?: (productId: string) => boolean;
  /** BT port wave 2 (auto parts): the till's catalogue item, if it has it. */
  productById?: (productId: string) => POSProduct | undefined;
  /** BT port wave 2 (hardware): put a line in the cart as built (a charge's line). */
  addLine?: (line: POSCartItem) => void;
}

/** BT port wave 2 (hardware): what a module adds to an item's line as it goes in (the cut pieces it sells). */
export interface TillAddExtra {
  pieces?: ReadonlyArray<{ id: string; code?: string; length: number }>;
}

/** BT port wave 2: a module that asks before an item goes in; true when it takes the add over (it calls `proceed` once). */
export type TillAddInterceptor = (args: { product: POSProduct; variant?: POSVariant; proceed: (extra: TillAddExtra | null) => void }) => boolean;

const INTERCEPTORS_KEY = "__posifyTillAddInterceptors";

function interceptors(): Map<string, TillAddInterceptor> {
  const holder = globalThis as unknown as Record<string, Map<string, TillAddInterceptor> | undefined>;
  return (holder[INTERCEPTORS_KEY] ??= new Map());
}

export function registerAddInterceptor(name: string, interceptor: TillAddInterceptor): void {
  interceptors().set(name, interceptor);
}

/** Whether a module took the add over; a module that throws takes nothing. */
export function interceptAdd(args: Parameters<TillAddInterceptor>[0]): boolean {
  for (const interceptor of interceptors().values()) {
    try {
      if (interceptor(args)) return true;
    } catch (error) {
      console.error("A till module failed on an item added", error);
    }
  }
  return false;
}

/** BT port wave 2: a sale the till has just finished (`saleId` null while it waits offline). */
export interface FinishedTillSale {
  saleId: string | null;
  number: string;
  synced: boolean;
  registerId: string;
  branchId: string;
  lines: ReadonlyArray<{ productId: string; kind: string; name: string; qty: number }>;
}

const SALE_LISTENERS_KEY = "__posifyFinishedSaleListeners";

function saleListeners(): Set<(sale: FinishedTillSale) => void> {
  const holder = globalThis as unknown as Record<string, Set<(sale: FinishedTillSale) => void> | undefined>;
  return (holder[SALE_LISTENERS_KEY] ??= new Set());
}

/** Hears every sale the till finishes; the returned function stops it. */
export function onTillSaleFinished(listener: (sale: FinishedTillSale) => void): () => void {
  saleListeners().add(listener);
  return () => {
    saleListeners().delete(listener);
  };
}

/** The terminal tells the modules a sale is finished; a listener that throws stops nothing. */
export function tillSaleFinished(sale: FinishedTillSale): void {
  for (const listener of saleListeners()) {
    try {
      listener(sale);
    } catch (error) {
      console.error("A till module failed on a finished sale", error);
    }
  }
}

export interface TillExtension {
  name: string;
  /** Rendered among the cart's toolbar buttons. */
  toolbar?: ComponentType<TillExtensionContext>;
  customer?: ComponentType<TillExtensionContext>;
  /** Always mounted (a dialog it opens itself). */
  host?: ComponentType<TillExtensionContext>;
}

export interface ProductKindHandlerArgs {
  product: POSProduct;
  variant?: POSVariant;
  /** Put a line in the cart as built (its own id). */
  addLine: (line: POSCartItem) => void;
}

const EXTENSIONS_KEY = "__posifyTillExtensions";
const HANDLERS_KEY = "__posifyProductKindHandlers";

function extensions(): Map<string, TillExtension> {
  const holder = globalThis as unknown as Record<string, Map<string, TillExtension> | undefined>;
  return (holder[EXTENSIONS_KEY] ??= new Map());
}

function handlers(): Map<string, (args: ProductKindHandlerArgs) => void> {
  const holder = globalThis as unknown as Record<string, Map<string, (args: ProductKindHandlerArgs) => void> | undefined>;
  return (holder[HANDLERS_KEY] ??= new Map());
}

export function registerTillExtension(extension: TillExtension): void {
  extensions().set(extension.name, extension);
}

export function registerProductKindHandler(kind: POSProduct["kind"], handler: (args: ProductKindHandlerArgs) => void): void {
  handlers().set(kind, handler);
}

/** The handler for a product of this kind, if a module takes such products over. */
export function getProductKindHandler(kind: POSProduct["kind"]): ((args: ProductKindHandlerArgs) => void) | undefined {
  return handlers().get(kind);
}

export function TillToolbarExtensions(context: TillExtensionContext) {
  return (
    <>
      {[...extensions().values()].map((extension) => (extension.toolbar ? <extension.toolbar key={extension.name} {...context} /> : null))}
    </>
  );
}

export function TillCustomerExtensions(context: TillExtensionContext) {
  return (
    <>
      {[...extensions().values()].map((extension) => (extension.customer ? <extension.customer key={extension.name} {...context} /> : null))}
    </>
  );
}

export function TillExtensionHosts(context: TillExtensionContext) {
  return (
    <>
      {[...extensions().values()].map((extension) => (extension.host ? <extension.host key={extension.name} {...context} /> : null))}
    </>
  );
}

import * as React from "react";

/**
 * W6-T1 (E-T-17): when the Counter's code column earns its width. A code that is only the name written again ("BEEF-TEHARI" for
 * "Beef Tehari") says nothing a cashier cannot read in the next column, so the column goes when every code in the list is
 * like that, and in a restaurant's till, where dishes are chosen by name.
 */

type CodedProduct = { name: string; sku?: string | null; barcode?: string | null };

const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * The code is the name's own letters (case, spaces and dashes aside). Only the whole name: a code that is the start of the name
 * ("100" for "100 Plus", "COKE" for "Coke Zero") still tells the products apart.
 */
export function codeRepeatsName(code: string, name: string): boolean {
  const a = letters(code);
  return a.length > 0 && a === letters(name);
}

/** At least one product has a code that tells something the name does not. */
export function hasInformativeCodes(products: ReadonlyArray<CodedProduct>): boolean {
  return products.some((product) => {
    const code = product.sku || product.barcode;
    return Boolean(code) && !codeRepeatsName(code as string, product.name);
  });
}

/**
 * Whether the Counter shows the code column, decided over the catalogue the till knows (`products`: the whole catalogue when the
 * till holds it, else the lists shown so far) and kept once on: moving between categories, or a list still loading, never takes
 * the column away and brings it back. `off`: never (a restaurant's till).
 */
export function useCodeColumn(products: ReadonlyArray<CodedProduct>, off: boolean): boolean {
  const [seen, setSeen] = React.useState(false);
  const informativeNow = React.useMemo(() => !seen && hasInformativeCodes(products), [seen, products]);
  if (informativeNow && !seen) setSeen(true);
  return !off && (seen || informativeNow);
}

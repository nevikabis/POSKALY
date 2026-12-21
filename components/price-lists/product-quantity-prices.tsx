"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "@/components/language/link";
import { Button } from "@/components/restaurant/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { TierMatrix, type Tier as MatrixTier, type TierColumn } from "@/components/patterns/tier-matrix";
import { decimalsOf, money, num, pl, symbolOf, type Page, type PriceListRow, type Tier } from "./pl-api";
import { usePlText } from "./pl-text";
import { useFieldLock } from "@/components/companies/company-scope";

interface OfProduct {
  lists: Array<{ listId: string; name: string; currency: string; state: string; variantId: string | null; tiers: Tier[] }>;
}

const newId = () => `tier_${Math.random().toString(36).slice(2, 10)}`;
const MAX_COLUMNS = 6;

/** Matrix rows from the lists' tiers: one row per quantity any list breaks at; a list's cell is its price there, else empty (inherits). */
function rowsOf(columns: Array<{ id: string; tiers: Tier[] }>): MatrixTier[] {
  const quantities = [...new Set(columns.flatMap((column) => column.tiers.map((tier) => String(num(tier.minQty)))))].sort((a, b) => Number(a) - Number(b));
  const list = quantities.length ? quantities : ["1"];
  return list.map((minQty) => ({
    id: newId(),
    minQty,
    prices: Object.fromEntries(columns.map((column) => [column.id, column.tiers.find((tier) => String(num(tier.minQty)) === minQty)?.price ?? null])),
  }));
}

/**
 * CG3 W3-T12 (COM-PL5, G6.5): the product form's "Quantity prices" card. K7 `TierMatrix` with a column per price list
 * that prices this product (at most 6; "Add column" picks another list), the shelf price as a caption (the pattern has
 * no read-only column), and a link to Manage price lists. The card is absent when the plan or the member lacks price
 * lists (the read answers 403). Saves each changed list's tiers for this product.
 */
export function ProductQuantityPrices({ productId, basePrice, currency, unit }: { productId: string; basePrice: number; currency: string; unit?: string }) {
  const pt = usePlText();
  // CG3 W3-J2 (COM-CO9): head office locks the quantity prices for franchise staff (read-only here) and hints it to head office.
  const lock = useFieldLock("price.quantity_prices");
  const [state, setState] = useState<"loading" | "absent" | "ready" | "error">("loading");
  const [columnsData, setColumnsData] = useState<Array<{ id: string; name: string; currency: string; variantId: string | null; tiers: Tier[] }>>([]);
  const [tiers, setTiers] = useState<MatrixTier[]>([]);
  const [initial, setInitial] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [allLists, setAllLists] = useState<PriceListRow[]>([]);
  const [chosen, setChosen] = useState("");

  const load = useCallback(async () => {
    try {
      const data = await pl<OfProduct>(`/api/v1/price-lists/of-product/${productId}`);
      const cols = data.lists.slice(0, MAX_COLUMNS).map((entry) => ({ id: entry.listId, name: entry.name, currency: entry.currency, variantId: entry.variantId, tiers: entry.tiers }));
      setColumnsData(cols);
      const rows = rowsOf(cols);
      setTiers(rows);
      setInitial(JSON.stringify(rows.map((row) => [row.minQty, row.prices])));
      setState("ready");
    } catch (error) {
      // 403: the plan or the member has no price lists: the card is not shown at all.
      const status = (error as { status?: number } | null)?.status;
      setState(status === 403 || status === 404 ? "absent" : "error");
    }
  }, [productId]);
  useEffect(() => {
    void load();
  }, [load]);

  const columns: TierColumn[] = useMemo(() => columnsData.map((column) => ({ id: column.id, label: column.name, currency: column.currency, symbol: symbolOf(column.currency), decimals: decimalsOf(column.currency) })), [columnsData]);
  const dirty = state === "ready" && JSON.stringify(tiers.map((row) => [row.minQty, row.prices])) !== initial;

  const openPicker = async () => {
    setPicking(true);
    try {
      setAllLists((await pl<Page<PriceListRow>>("/api/v1/price-lists?limit=200")).items.filter((row) => !columnsData.some((column) => column.id === row.id)));
    } catch {
      setAllLists([]);
    }
  };
  const addColumn = () => {
    const row = allLists.find((entry) => entry.id === chosen);
    if (!row) return;
    setColumnsData((current) => [...current, { id: row.id, name: row.name, currency: row.currency, variantId: null, tiers: [] }]);
    setTiers((current) => current.map((tier) => ({ ...tier, prices: { ...tier.prices, [row.id]: null } })));
    setPicking(false);
    setChosen("");
  };

  const save = async () => {
    setSaving(true);
    setProblem(null);
    try {
      for (const column of columnsData) {
        const next: Tier[] = tiers
          .filter((row) => row.minQty !== "" && row.prices[column.id])
          .sort((a, b) => num(a.minQty) - num(b.minQty))
          .map((row) => ({ minQty: row.minQty, price: row.prices[column.id] as string, percentOff: null }));
        const before = JSON.stringify(column.tiers.map((tier) => [String(num(tier.minQty)), tier.price]));
        if (before === JSON.stringify(next.map((tier) => [String(num(tier.minQty)), tier.price]))) continue;
        await pl(`/api/v1/price-lists/${column.id}/items`, { method: "PUT", body: { items: [{ productId, variantId: column.variantId, tiers: next }] } });
      }
      toast.success(pt("product.saved", "Quantity prices saved"));
      await load();
    } catch (error) {
      setProblem(describeApiError(error, pt("common.saveFailed", "This was not saved.")));
    } finally {
      setSaving(false);
    }
  };

  if (state === "absent") return null;
  return (
    <section aria-labelledby="qty-prices-title" className="flex flex-col gap-4 rounded-card border border-border bg-card p-5 shadow-card" data-testid="quantity-prices-card">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="qty-prices-title" className="text-title-3 font-semibold">
            {pt("lists.quantityPrices", "Quantity prices")} {lock.mark}
          </h2>
          <p className="text-small text-ink-2">{pt("product.base", "Base price {price}. A list's quantity breaks apply to customers on that list.", { price: money(basePrice, currency) })}</p>
          {lock.help}
        </div>
      </div>
      {state === "loading" ? <Skeleton className="h-32 w-full" /> : null}
      {state === "error" ? (
        <div role="alert" className="flex items-center justify-between gap-3 text-small text-status-danger-ink">
          <span>{pt("product.loadFailed", "Could not load the quantity prices")}</span>
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            {pt("common.retry", "Retry")}
          </Button>
        </div>
      ) : null}
      {state === "ready" && columns.length === 0 ? (
        <p className="text-small text-ink-2">{pt("product.none", "No price list prices this product yet.")}</p>
      ) : null}
      {state === "ready" && columns.length > 0 ? <TierMatrix columns={columns} tiers={tiers} unit={unit} readOnly={lock.locked} onChange={setTiers} onAddColumn={columns.length < MAX_COLUMNS && !lock.locked ? () => void openPicker() : undefined} /> : null}
      {state === "ready" && columns.length === 0 && !lock.locked ? (
        <div>
          <Button variant="secondary" size="sm" onClick={() => void openPicker()}>
            {pt("product.addColumn", "Add column")}
          </Button>
        </div>
      ) : null}
      {problem ? (
        <p role="alert" className="text-small text-status-danger-ink">
          {problem}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/products/price-lists" className="text-small text-action-ink hover:underline">
          {pt("product.manage", "Manage price lists")}
        </Link>
        {dirty && !lock.locked ? (
          <Button type="button" onClick={() => void save()} loading={saving}>
            {pt("product.save", "Save quantity prices")}
          </Button>
        ) : null}
      </div>

      <Dialog open={picking} onOpenChange={setPicking}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>{pt("product.addColumn", "Add column")}</DialogTitle>
            <DialogDescription>{pt("product.pickList", "Choose a price list to give this product quantity prices on.")}</DialogDescription>
          </DialogHeader>
          <NativeSelect aria-label={pt("product.pickListLabel", "Choose a price list")} value={chosen} onChange={(event) => setChosen(event.target.value)}>
            <option value="">{pt("new.pickList", "Choose a list")}</option>
            {allLists.map((row) => (
              <option key={row.id} value={row.id}>
                {`${row.name} (${row.currency})`}
              </option>
            ))}
          </NativeSelect>
          <DialogFooter>
            <Button variant="quiet" onClick={() => setPicking(false)}>
              {pt("common.cancel", "Cancel")}
            </Button>
            <Button onClick={addColumn} disabled={!chosen}>
              {pt("product.addColumn", "Add column")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

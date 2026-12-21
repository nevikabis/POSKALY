"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { PageHeader } from "@/components/common/page-header";
import { PurchaseItemPicker } from "@/components/purchasing/purchase-item-picker";
import { SupplierPicker, type PickedSupplier } from "@/components/purchasing/supplier-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { addDays } from "@/lib/dates/business-time";
import { localDateToDay } from "@/lib/dates/date-filter";
import { money, newKey, qty, wsGet, wsPost, type Claim, type ClaimHeader, type ReportRow, type Scheme } from "./scheme-api";

/**
 * BT W3 Wholesale (D-765; 04-wholesale "Free goods & scheme settlement"): Purchases → Supplier schemes, a wholesaler's
 * page (the type-only `wholesale.schemes`, PAGE_FEATURES).
 *
 * - Schemes: a supplier's buy X get Y free or rate over a period, the supplier's and the shop's share; end or cancel one.
 * - Claims: claim a supplier's period; open a claim to record money or goods the supplier gave back, in part.
 * - Report: per scheme, free units and value given, the supplier's part accrued, claimed, recovered and outstanding.
 */

type Tab = "schemes" | "claims" | "report";
interface Ref {
  id: string;
  name: string;
}

const today = () => localDateToDay(new Date());
const monthStart = () => `${today().slice(0, 8)}01`;

function useBranchList(): Ref[] {
  const [branches, setBranches] = useState<Ref[]>([]);
  useEffect(() => {
    apiClient
      .get<{ locations: Array<{ id: string; name: string }> }>("/api/locations")
      .then((answer) => setBranches((answer.locations ?? []).map((row) => ({ id: row.id, name: row.name }))))
      .catch(() => setBranches([]));
  }, []);
  return branches;
}

export function SupplierSchemesPage({ canManage, canClaim }: { canManage: boolean; canClaim: boolean }) {
  const t = useFallbackTranslator(useTranslations());
  const [tab, setTab] = useState<Tab>("schemes");
  return (
    <div className="mx-auto w-full max-w-[1100px] space-y-6 px-4 py-6 sm:px-6" data-testid="supplier-schemes-page">
      <PageHeader title={t("wholesale.schemes.pageTitle", "Supplier schemes")} description={t("wholesale.schemes.pageDescription", "Free goods and rates your suppliers fund: given at the till, claimed back from the supplier.")} />
      <div className="flex gap-2" role="tablist">
        {(["schemes", "claims", "report"] as const).map((key) => (
          <Button key={key} size="sm" role="tab" aria-selected={tab === key} variant={tab === key ? "default" : "secondary"} onClick={() => setTab(key)}>
            {key === "schemes" ? t("wholesale.schemes.tabSchemes", "Schemes") : key === "claims" ? t("wholesale.schemes.tabClaims", "Claims") : t("wholesale.schemes.tabReport", "Report")}
          </Button>
        ))}
      </div>
      {tab === "schemes" ? <SchemesTab canManage={canManage} /> : tab === "claims" ? <ClaimsTab canClaim={canClaim} /> : <ReportTab />}
    </div>
  );
}

function SchemesTab({ canManage }: { canManage: boolean }) {
  const t = useFallbackTranslator(useTranslations());
  const [schemes, setSchemes] = useState<Scheme[] | null>(null);
  const [supplier, setSupplier] = useState<PickedSupplier | null>(null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"free_goods" | "rate">("free_goods");
  const [buyQty, setBuyQty] = useState("10");
  const [getQty, setGetQty] = useState("1");
  const [ratePercent, setRatePercent] = useState("");
  const [share, setShare] = useState("100");
  const [startsOn, setStartsOn] = useState(today);
  const [endsOn, setEndsOn] = useState(() => addDays(startsOn, 30));
  const [products, setProducts] = useState<Ref[]>([]);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setSchemes((await wsGet<{ schemes: Scheme[] }>("/wholesale-schemes", { status: "all" })).schemes);
    } catch (error) {
      setSchemes([]);
      toast.error(describeApiError(error, t("wholesale.schemes.loadFailed", "The schemes could not be loaded")));
    }
  }, [t]);
  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    if (!supplier) return;
    setSaving(true);
    try {
      await wsPost("/wholesale-schemes", {
        name,
        supplierId: supplier.id,
        kind,
        buyQty: kind === "free_goods" ? buyQty : null,
        getQty: kind === "free_goods" ? getQty : null,
        ratePercent: kind === "rate" ? ratePercent : null,
        supplierSharePercent: share,
        startsOn,
        endsOn,
        productIds: products.map((product) => product.id),
      });
      toast.success(t("wholesale.schemes.created", "The scheme is on at the till"));
      setName("");
      setProducts([]);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("wholesale.schemes.saveFailed", "The scheme was not saved")));
    } finally {
      setSaving(false);
    }
  };

  const close = async (scheme: Scheme, to: "ended" | "cancelled") => {
    try {
      await wsPost(`/wholesale-schemes/${scheme.id}/close`, { to });
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("wholesale.schemes.saveFailed", "The scheme was not saved")));
    }
  };

  const shopShare = Math.max(0, 100 - (Number(share) || 0));
  return (
    <div className="space-y-6">
      {canManage ? (
        <section className="space-y-3 rounded-md border border-line p-4" data-testid="scheme-form">
          <h2 className="text-body font-semibold">{t("wholesale.schemes.newTitle", "New scheme")}</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <SupplierPicker value={supplier} onChange={setSupplier} id="scheme-supplier" />
            <Input aria-label={t("wholesale.schemes.name", "Name")} placeholder={t("wholesale.schemes.namePlaceholder", "Eid carton offer")} value={name} onChange={(event) => setName(event.target.value)} />
            <NativeSelect aria-label={t("wholesale.schemes.kind", "Kind")} value={kind} onChange={(event) => setKind(event.target.value as "free_goods" | "rate")}>
              <option value="free_goods">{t("wholesale.schemes.freeGoods", "Buy X get Y free")}</option>
              <option value="rate">{t("wholesale.schemes.rate", "A rate off the price")}</option>
            </NativeSelect>
            {kind === "free_goods" ? (
              <div className="flex items-center gap-2 text-small">
                <span>{t("wholesale.schemes.buy", "Buy")}</span>
                <Input aria-label={t("wholesale.schemes.buy", "Buy")} inputMode="decimal" className="w-20" value={buyQty} onChange={(event) => setBuyQty(event.target.value)} />
                <span>{t("wholesale.schemes.getFree", "get free")}</span>
                <Input aria-label={t("wholesale.schemes.getFree", "get free")} inputMode="decimal" className="w-20" value={getQty} onChange={(event) => setGetQty(event.target.value)} />
                <span className="text-caption text-ink-3">
                  {t("wholesale.schemes.unitHint", "In each product's stock unit: 10 cartons of 24 with one free is buy 240, get 24.")}
                </span>
              </div>
            ) : (
              <Input aria-label={t("wholesale.schemes.ratePercent", "Percent off")} inputMode="decimal" placeholder="%" value={ratePercent} onChange={(event) => setRatePercent(event.target.value)} />
            )}
            <div className="flex items-center gap-2 text-small">
              <span>{t("wholesale.schemes.supplierShare", "Supplier funds")}</span>
              <Input aria-label={t("wholesale.schemes.supplierShare", "Supplier funds")} inputMode="decimal" className="w-20" value={share} onChange={(event) => setShare(event.target.value)} />
              <span>% · {t("wholesale.schemes.shopShare", "shop")} {shopShare}%</span>
            </div>
            <div className="flex items-center gap-2">
              <Input aria-label={t("wholesale.common.from", "From")} type="date" value={startsOn} onChange={(event) => setStartsOn(event.target.value)} />
              <Input aria-label={t("wholesale.common.to", "To")} type="date" value={endsOn} onChange={(event) => setEndsOn(event.target.value)} />
            </div>
          </div>
          <PurchaseItemPicker
            locationId=""
            taken={new Set(products.map((product) => `${product.id}|`))}
            placeholder={t("wholesale.schemes.addProduct", "Add a product the scheme covers")}
            onPick={(item) => setProducts((list) => (list.some((each) => each.id === item.productId) ? list : [...list, { id: item.productId, name: item.name }]))}
          />
          <ul className="flex flex-wrap gap-2 text-small">
            {products.map((product) => (
              <li key={product.id} className="flex items-center gap-1 rounded border border-line px-2 py-0.5">
                {product.name}
                <Button type="button" variant="quiet" size="icon-sm" aria-label={t("wholesale.common.remove", "Remove")} onClick={() => setProducts((list) => list.filter((each) => each.id !== product.id))}>
                  ×
                </Button>
              </li>
            ))}
          </ul>
          <Button disabled={saving || !supplier || !name.trim() || products.length === 0} onClick={() => void create()}>
            {t("wholesale.schemes.save", "Save scheme")}
          </Button>
        </section>
      ) : null}
      {schemes === null ? (
        <Skeleton className="h-40 w-full" />
      ) : schemes.length === 0 ? (
        <p className="text-small text-ink-2">{t("wholesale.schemes.none", "No scheme yet.")}</p>
      ) : (
        <table className="w-full text-small" data-testid="schemes-table">
          <thead className="text-start text-ink-3">
            <tr>
              <th className="py-1">{t("wholesale.schemes.name", "Name")}</th>
              <th className="py-1">{t("wholesale.schemes.supplier", "Supplier")}</th>
              <th className="py-1">{t("wholesale.schemes.terms", "Terms")}</th>
              <th className="py-1">{t("wholesale.schemes.period", "Period")}</th>
              <th className="py-1">{t("wholesale.common.status", "Status")}</th>
              <th className="py-1" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {schemes.map((scheme) => (
              <tr key={scheme.id} data-scheme-row={scheme.id}>
                <td className="py-1 font-medium">{scheme.name}</td>
                <td className="py-1">{scheme.supplier.name}</td>
                <td className="py-1">
                  {scheme.kind === "free_goods"
                    ? t("wholesale.schemes.buyGet", "Buy {buy} get {get} free", { buy: qty(scheme.buyQty), get: qty(scheme.getQty) })
                    : t("wholesale.schemes.rateOff", "{rate}% off", { rate: qty(scheme.ratePercent) })}
                  {" · "}
                  {t("wholesale.schemes.funded", "supplier {supplier}% / shop {shop}%", { supplier: qty(scheme.supplierSharePercent), shop: qty(scheme.shopSharePercent) })}
                </td>
                <td className="py-1">
                  {scheme.startsOn} – {scheme.endsOn}
                </td>
                <td className="py-1">{t(`wholesale.schemes.status.${scheme.status}`, scheme.status)}</td>
                <td className="py-1 text-end">
                  {canManage && scheme.status === "active" ? (
                    <span className="flex justify-end gap-2">
                      <Button size="sm" variant="secondary" onClick={() => void close(scheme, "ended")}>
                        {t("wholesale.schemes.end", "End now")}
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => void close(scheme, "cancelled")}>
                        {t("wholesale.schemes.cancel", "Cancel")}
                      </Button>
                    </span>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function ClaimsTab({ canClaim }: { canClaim: boolean }) {
  const t = useFallbackTranslator(useTranslations());
  const branches = useBranchList();
  const [claims, setClaims] = useState<ClaimHeader[] | null>(null);
  const [supplier, setSupplier] = useState<PickedSupplier | null>(null);
  const [fromDay, setFromDay] = useState(monthStart());
  const [toDay, setToDay] = useState(today());
  const [open, setOpen] = useState<Claim | null>(null);

  const load = useCallback(async () => {
    try {
      setClaims((await wsGet<{ claims: ClaimHeader[] }>("/wholesale-schemes/claims", { status: "all" })).claims);
    } catch (error) {
      setClaims([]);
      toast.error(describeApiError(error, t("wholesale.claims.loadFailed", "The claims could not be loaded")));
    }
  }, [t]);
  useEffect(() => {
    void load();
  }, [load]);

  const claim = async () => {
    if (!supplier) return;
    try {
      const made = await wsPost<Claim>("/wholesale-schemes/claims", { supplierId: supplier.id, fromDay, toDay, requestKey: newKey() });
      toast.success(t("wholesale.claims.created", "Claim {number} made", { number: made.number }));
      setOpen(made);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("wholesale.claims.saveFailed", "The claim was not made")));
    }
  };

  const openClaim = async (id: string) => {
    try {
      setOpen(await wsGet<Claim>(`/wholesale-schemes/claims/${id}`));
    } catch (error) {
      toast.error(describeApiError(error, t("wholesale.claims.loadFailed", "The claims could not be loaded")));
    }
  };

  return (
    <div className="space-y-6">
      {canClaim ? (
        <section className="flex flex-wrap items-end gap-3 rounded-md border border-line p-4" data-testid="claim-form">
          <div className="min-w-[240px]">
            <SupplierPicker value={supplier} onChange={setSupplier} id="claim-supplier" />
          </div>
          <Input aria-label={t("wholesale.common.from", "From")} type="date" className="w-[170px]" value={fromDay} onChange={(event) => setFromDay(event.target.value)} />
          <Input aria-label={t("wholesale.common.to", "To")} type="date" className="w-[170px]" value={toDay} onChange={(event) => setToDay(event.target.value)} />
          <Button disabled={!supplier} onClick={() => void claim()}>
            {t("wholesale.claims.make", "Claim these days")}
          </Button>
        </section>
      ) : null}
      {claims === null ? (
        <Skeleton className="h-40 w-full" />
      ) : claims.length === 0 ? (
        <p className="text-small text-ink-2">{t("wholesale.claims.none", "No claim yet.")}</p>
      ) : (
        <table className="w-full text-small" data-testid="claims-table">
          <thead className="text-start text-ink-3">
            <tr>
              <th className="py-1">{t("wholesale.claims.number", "Claim")}</th>
              <th className="py-1">{t("wholesale.schemes.supplier", "Supplier")}</th>
              <th className="py-1">{t("wholesale.schemes.period", "Period")}</th>
              <th className="py-1 text-end">{t("wholesale.claims.amount", "Claimed")}</th>
              <th className="py-1 text-end">{t("wholesale.claims.recovered", "Recovered")}</th>
              <th className="py-1 text-end">{t("wholesale.claims.outstanding", "Outstanding")}</th>
              <th className="py-1">{t("wholesale.common.status", "Status")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {claims.map((row) => (
              <tr key={row.id} className="cursor-pointer hover:bg-muted/40" onClick={() => void openClaim(row.id)} data-claim-row={row.id}>
                <td className="py-1 font-medium">{row.number}</td>
                <td className="py-1">{row.supplier.name}</td>
                <td className="py-1">
                  {row.fromDay} – {row.toDay}
                </td>
                <td className="py-1 text-end">{money(row.amount)}</td>
                <td className="py-1 text-end">{money(row.recoveredAmount)}</td>
                <td className="py-1 text-end font-medium">{money(row.outstanding)}</td>
                <td className="py-1">{t(`wholesale.claims.status.${row.status}`, row.status)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open ? (
        <ClaimPanel
          claim={open}
          branches={branches}
          canClaim={canClaim}
          onChange={async (next) => {
            setOpen(next);
            await load();
          }}
        />
      ) : null}
    </div>
  );
}

function ClaimPanel({ claim, branches, canClaim, onChange }: { claim: Claim; branches: Ref[]; canClaim: boolean; onChange: (claim: Claim) => Promise<void> }) {
  const t = useFallbackTranslator(useTranslations());
  const [kind, setKind] = useState<"money" | "goods">("money");
  const [amount, setAmount] = useState("");
  const [locationId, setLocationId] = useState("");
  const [method, setMethod] = useState("cash");
  const [reference, setReference] = useState("");
  const [product, setProduct] = useState<Ref | null>(null);
  const [goodsQty, setGoodsQty] = useState("");
  const settle = async () => {
    try {
      const body =
        kind === "money"
          ? { kind, amount, locationId, method, reference: reference || undefined, requestKey: newKey() }
          : { kind, amount, locationId, productId: product?.id, qty: goodsQty, reference: reference || undefined, requestKey: newKey() };
      await onChange(await wsPost<Claim>(`/wholesale-schemes/claims/${claim.id}/settlements`, body));
      setAmount("");
      setReference("");
      toast.success(t("wholesale.claims.settled", "Recorded"));
    } catch (error) {
      toast.error(describeApiError(error, t("wholesale.claims.settleFailed", "Not recorded")));
    }
  };
  const cancel = async () => {
    try {
      await onChange(await wsPost<Claim>(`/wholesale-schemes/claims/${claim.id}/cancel`, {}));
    } catch (error) {
      toast.error(describeApiError(error, t("wholesale.claims.settleFailed", "Not recorded")));
    }
  };
  const live = claim.status === "open" || claim.status === "partly_settled";
  return (
    <section className="space-y-3 rounded-md border border-line p-4" data-testid="claim-panel">
      <h2 className="text-body font-semibold">
        {claim.number} · {claim.supplier.name} · {t("wholesale.claims.outstanding", "Outstanding")} {money(claim.outstanding)}
      </h2>
      <table className="w-full text-small">
        <tbody className="divide-y divide-line">
          {claim.entries.map((entry) => (
            <tr key={entry.id}>
              <td className="py-1">{entry.day}</td>
              <td className="py-1">{entry.saleNumber}</td>
              <td className="py-1">{entry.schemeName}</td>
              <td className="py-1">{entry.kind === "accrual" ? t("wholesale.claims.given", "Given") : t("wholesale.claims.returned", "Returned")}</td>
              <td className="py-1 text-end">{qty(entry.freeQty)}</td>
              <td className="py-1 text-end">{money(entry.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {claim.settlements.length ? (
        <ul className="text-small text-ink-2">
          {claim.settlements.map((settlement) => (
            <li key={settlement.id}>
              {settlement.at.slice(0, 10)} · {settlement.kind === "money" ? t("wholesale.claims.money", "Money") : t("wholesale.claims.goods", "Goods")} · {money(settlement.amount)}
              {settlement.qty ? ` (${qty(settlement.qty)})` : ""}
              {settlement.reference ? ` · ${settlement.reference}` : ""}
            </li>
          ))}
        </ul>
      ) : null}
      {canClaim && live ? (
        <div className="flex flex-wrap items-end gap-2">
          <NativeSelect aria-label={t("wholesale.claims.how", "Recovered as")} value={kind} onChange={(event) => setKind(event.target.value as "money" | "goods")}>
            <option value="money">{t("wholesale.claims.money", "Money")}</option>
            <option value="goods">{t("wholesale.claims.goods", "Goods")}</option>
          </NativeSelect>
          <NativeSelect aria-label={t("wholesale.common.branch", "Branch")} value={locationId} onChange={(event) => setLocationId(event.target.value)}>
            <option value="">{t("wholesale.common.chooseBranch", "Choose a branch")}</option>
            {branches.map((branch) => (
              <option key={branch.id} value={branch.id}>
                {branch.name}
              </option>
            ))}
          </NativeSelect>
          {kind === "money" ? (
            <NativeSelect aria-label={t("wholesale.claims.method", "Method")} value={method} onChange={(event) => setMethod(event.target.value)}>
              <option value="cash">{t("wholesale.claims.cash", "Cash")}</option>
              <option value="bank">{t("wholesale.claims.bank", "Bank")}</option>
            </NativeSelect>
          ) : (
            <>
              <div className="min-w-[220px]">
                <PurchaseItemPicker locationId={locationId} taken={new Set()} onPick={(item) => setProduct({ id: item.productId, name: item.name })} placeholder={product?.name ?? t("wholesale.claims.product", "Product received")} />
              </div>
              <Input aria-label={t("wholesale.claims.qty", "Quantity")} inputMode="decimal" className="w-24" value={goodsQty} onChange={(event) => setGoodsQty(event.target.value)} />
            </>
          )}
          <Input aria-label={t("wholesale.claims.value", "Value")} inputMode="decimal" className="w-32" value={amount} onChange={(event) => setAmount(event.target.value)} />
          <Input aria-label={t("wholesale.claims.reference", "Reference")} className="w-40" value={reference} onChange={(event) => setReference(event.target.value)} />
          <Button disabled={!amount || !locationId || (kind === "goods" && (!product || !goodsQty))} onClick={() => void settle()}>
            {t("wholesale.claims.record", "Record")}
          </Button>
          {claim.status === "open" && Number(claim.recoveredAmount) === 0 ? (
            <Button variant="secondary" onClick={() => void cancel()}>
              {t("wholesale.claims.cancel", "Cancel claim")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function ReportTab() {
  const t = useFallbackTranslator(useTranslations());
  const [fromDay, setFromDay] = useState("");
  const [toDay, setToDay] = useState("");
  const [report, setReport] = useState<{ rows: ReportRow[]; totals: Omit<ReportRow, "schemeId" | "schemeName" | "supplierName" | "status"> } | null>(null);
  useEffect(() => {
    wsGet<{ rows: ReportRow[]; totals: Omit<ReportRow, "schemeId" | "schemeName" | "supplierName" | "status"> }>("/wholesale-schemes/report", { fromDay: fromDay || undefined, toDay: toDay || undefined })
      .then(setReport)
      .catch((error) => {
        setReport({ rows: [], totals: { freeQty: "0", givenValue: "0", accrued: "0", claimed: "0", recovered: "0", outstanding: "0", unclaimed: "0" } });
        toast.error(describeApiError(error, t("wholesale.report.loadFailed", "The report could not be loaded")));
      });
  }, [fromDay, toDay, t]);
  return (
    <section className="space-y-3">
      <div className="flex gap-2">
        <Input aria-label={t("wholesale.common.from", "From")} type="date" className="w-[170px]" value={fromDay} onChange={(event) => setFromDay(event.target.value)} />
        <Input aria-label={t("wholesale.common.to", "To")} type="date" className="w-[170px]" value={toDay} onChange={(event) => setToDay(event.target.value)} />
      </div>
      {report === null ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <table className="w-full text-small" data-testid="scheme-report">
          <thead className="text-start text-ink-3">
            <tr>
              <th className="py-1">{t("wholesale.schemes.name", "Name")}</th>
              <th className="py-1">{t("wholesale.schemes.supplier", "Supplier")}</th>
              <th className="py-1 text-end">{t("wholesale.report.freeQty", "Free units")}</th>
              <th className="py-1 text-end">{t("wholesale.report.given", "Given")}</th>
              <th className="py-1 text-end">{t("wholesale.report.accrued", "Owed by supplier")}</th>
              <th className="py-1 text-end">{t("wholesale.claims.amount", "Claimed")}</th>
              <th className="py-1 text-end">{t("wholesale.claims.recovered", "Recovered")}</th>
              <th className="py-1 text-end">{t("wholesale.claims.outstanding", "Outstanding")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {report.rows.map((row) => (
              <tr key={row.schemeId}>
                <td className="py-1 font-medium">{row.schemeName}</td>
                <td className="py-1">{row.supplierName}</td>
                <td className="py-1 text-end">{qty(row.freeQty)}</td>
                <td className="py-1 text-end">{money(row.givenValue)}</td>
                <td className="py-1 text-end">{money(row.accrued)}</td>
                <td className="py-1 text-end">{money(row.claimed)}</td>
                <td className="py-1 text-end">{money(row.recovered)}</td>
                <td className="py-1 text-end font-medium">{money(row.outstanding)}</td>
              </tr>
            ))}
            <tr className="font-semibold">
              <td className="py-1" colSpan={2}>
                {t("wholesale.report.total", "Total")}
              </td>
              <td className="py-1 text-end">{qty(report.totals.freeQty)}</td>
              <td className="py-1 text-end">{money(report.totals.givenValue)}</td>
              <td className="py-1 text-end">{money(report.totals.accrued)}</td>
              <td className="py-1 text-end">{money(report.totals.claimed)}</td>
              <td className="py-1 text-end">{money(report.totals.recovered)}</td>
              <td className="py-1 text-end">{money(report.totals.outstanding)}</td>
            </tr>
          </tbody>
        </table>
      )}
    </section>
  );
}

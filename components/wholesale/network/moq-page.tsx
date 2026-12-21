"use client";

import { useCallback, useEffect, useState } from "react";
import { PageHeader } from "@/components/common/page-header";
import { CustomerSearch, ProductSearch, useHardwareT, type Ref } from "@/components/hardware/pickers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { dec, moqGet, moqPost, WHOLESALE_TRADES, type MoqFlag, type MoqRule } from "./network-api";

/**
 * BT W1 Wholesale (D-763; 00-shared `moq`, 04-wholesale.md "Customer MOQ"): Sales → Minimum orders, while Settings →
 * Inventory "Customer minimum order" is on (every type may switch it on; wholesale starts with it).
 *
 * - The rules: a product's minimum quantity and pack, for everyone, one trade type or one customer (the customer's over the
 *   trade's over everyone's). Held on quotations, on confirming a sales order, at the till (online) and in the B2B portal.
 * - An override: who holds `sales.moq_override` lets the next quotation, sales order or till sale of a customer (or a
 *   walk-in) go under the minimum, with a reason (two hours, used once, in the Activity log).
 * - Offline till sales replayed under the minimum: accepted (the goods left) and listed here to review.
 */

type Scope = "everyone" | "trade" | "customer";
type DocumentKind = "quotation" | "sales_order" | "sale";

export function MoqPage({ canEdit, canOverride, canReview }: { canEdit: boolean; canOverride: boolean; canReview: boolean }) {
  const t = useHardwareT();
  const [rules, setRules] = useState<MoqRule[] | null>(null);
  const [on, setOn] = useState(true);
  const [flags, setFlags] = useState<MoqFlag[]>([]);

  const load = useCallback(async () => {
    try {
      const answer = await moqGet<{ on: boolean; rules: MoqRule[] }>("/rules");
      setOn(answer.on);
      setRules(answer.rules);
    } catch (error) {
      setRules([]);
      toast.error(describeApiError(error, t("wholesale.moq.loadFailed", "The minimum orders could not be loaded")));
    }
    moqGet<{ flags: MoqFlag[] }>("/flags", { status: "open" })
      .then((answer) => setFlags(answer.flags))
      .catch(() => setFlags([]));
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const qty = (value: string | null) => (value === null ? "—" : dec(value).toLocaleString(undefined, { maximumFractionDigits: 6 }));
  const scopeOf = (rule: MoqRule) => (rule.customerName ? rule.customerName : rule.tradeType ? t(`wholesale.network.trades.${rule.tradeType}`, rule.tradeLabel ?? rule.tradeType) : t("wholesale.moq.everyone", "Everyone"));

  const remove = async (id: string) => {
    try {
      await moqPost(`/rules/${id}/void`);
      void load();
    } catch (error) {
      toast.error(describeApiError(error, t("wholesale.moq.saveFailed", "Not saved")));
    }
  };

  const clear = async (id: string) => {
    try {
      await moqPost(`/flags/${id}/clear`, { note: null });
      void load();
    } catch (error) {
      toast.error(describeApiError(error, t("wholesale.moq.saveFailed", "Not saved")));
    }
  };

  return (
    <div className="mx-auto w-full max-w-[1100px] space-y-6 px-4 py-6 sm:px-6" data-testid="moq-page">
      <PageHeader title={t("wholesale.moq.pageTitle", "Minimum orders")} description={t("wholesale.moq.pageDescription", "The least a customer may order of a product, and in what packs.")} />
      {!on ? <p className="rounded-md border border-line p-3 text-small">{t("wholesale.moq.off", "Customer minimum orders are off. Switch them on in Settings → Inventory.")}</p> : null}
      {canEdit && on ? <RuleForm onSaved={load} /> : null}
      <section className="space-y-2">
        <h2 className="text-body font-semibold">{t("wholesale.moq.rulesTitle", "Rules")}</h2>
        {rules === null ? (
          <Skeleton className="h-32 w-full" />
        ) : rules.length === 0 ? (
          <p className="text-small text-ink-2">{t("wholesale.moq.noRules", "No minimum order yet.")}</p>
        ) : (
          <table className="w-full text-small" data-testid="moq-rules">
            <thead className="text-start text-ink-3">
              <tr>
                <th className="py-1">{t("wholesale.moq.product", "Product")}</th>
                <th className="py-1">{t("wholesale.moq.for", "For")}</th>
                <th className="py-1 text-end">{t("wholesale.moq.minQty", "Minimum")}</th>
                <th className="py-1 text-end">{t("wholesale.moq.packQty", "In packs of")}</th>
                <th />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rules.map((rule) => (
                <tr key={rule.id} data-moq-rule={rule.id}>
                  <td className="py-1">{rule.productName}</td>
                  <td className="py-1">{scopeOf(rule)}</td>
                  <td className="py-1 text-end">{qty(rule.minQty)}</td>
                  <td className="py-1 text-end">{qty(rule.packQty)}</td>
                  <td className="py-1 text-end">
                    {canEdit && on ? (
                      <Button size="sm" variant="secondary" onClick={() => void remove(rule.id)}>
                        {t("wholesale.moq.remove", "Remove")}
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {canOverride && on ? <OverrideForm /> : null}
      <section className="space-y-2">
        <h2 className="text-body font-semibold">{t("wholesale.moq.flagsTitle", "Offline sales under the minimum")}</h2>
        {flags.length === 0 ? (
          <p className="text-small text-ink-2">{t("wholesale.moq.noFlags", "None to review.")}</p>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line text-small" data-testid="moq-flags">
            {flags.map((flag) => (
              <li key={flag.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span>
                  {flag.saleNumber} · {flag.customerName ?? t("wholesale.moq.walkIn", "Walk-in")} · {flag.productName}: {qty(flag.qty)} / {qty(flag.minQty)}
                </span>
                {canReview ? (
                  <Button size="sm" variant="secondary" onClick={() => void clear(flag.id)}>
                    {t("wholesale.moq.reviewed", "Reviewed")}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function RuleForm({ onSaved }: { onSaved: () => void }) {
  const t = useHardwareT();
  const [product, setProduct] = useState<Ref | null>(null);
  const [scope, setScope] = useState<Scope>("everyone");
  const [tradeType, setTradeType] = useState("dealer");
  const [customer, setCustomer] = useState<Ref | null>(null);
  const [minQty, setMinQty] = useState("");
  const [packQty, setPackQty] = useState("");
  const save = async () => {
    if (!product) return;
    try {
      await moqPost("/rules", {
        productId: product.id,
        tradeType: scope === "trade" ? tradeType : null,
        customerId: scope === "customer" ? (customer?.id ?? null) : null,
        minQty: minQty.trim(),
        packQty: packQty.trim() ? packQty.trim() : null,
      });
      toast.success(t("wholesale.moq.saved", "Saved"));
      setMinQty("");
      setPackQty("");
      onSaved();
    } catch (error) {
      toast.error(describeApiError(error, t("wholesale.moq.saveFailed", "Not saved")));
    }
  };
  return (
    <section className="space-y-3 rounded-md border border-line p-3" data-testid="moq-rule-form">
      <h2 className="text-body font-semibold">{t("wholesale.moq.addRule", "Set a minimum order")}</h2>
      <ProductSearch label={t("wholesale.moq.product", "Product")} picked={product} onPick={setProduct} />
      <div className="flex flex-wrap items-end gap-3">
        <NativeSelect aria-label={t("wholesale.moq.for", "For")} value={scope} onChange={(event) => setScope(event.target.value as Scope)}>
          <option value="everyone">{t("wholesale.moq.everyone", "Everyone")}</option>
          <option value="trade">{t("wholesale.moq.oneTrade", "One trade type")}</option>
          <option value="customer">{t("wholesale.moq.oneCustomer", "One customer")}</option>
        </NativeSelect>
        {scope === "trade" ? (
          <NativeSelect aria-label={t("wholesale.network.tradeType", "Trade type")} value={tradeType} onChange={(event) => setTradeType(event.target.value)}>
            {WHOLESALE_TRADES.map((word) => (
              <option key={word.key} value={word.key}>
                {t(`wholesale.network.trades.${word.key}`, word.label)}
              </option>
            ))}
          </NativeSelect>
        ) : null}
        <Input aria-label={t("wholesale.moq.minQty", "Minimum")} inputMode="decimal" className="h-9 w-[120px]" placeholder={t("wholesale.moq.minQty", "Minimum")} value={minQty} onChange={(event) => setMinQty(event.target.value)} />
        <Input aria-label={t("wholesale.moq.packQty", "In packs of")} inputMode="decimal" className="h-9 w-[120px]" placeholder={t("wholesale.moq.packQty", "In packs of")} value={packQty} onChange={(event) => setPackQty(event.target.value)} />
        <Button size="sm" disabled={!product || !minQty.trim() || (scope === "customer" && !customer)} onClick={() => void save()}>
          {t("wholesale.moq.save", "Save")}
        </Button>
      </div>
      {scope === "customer" ? <CustomerSearch label={t("wholesale.moq.customer", "Customer")} picked={customer} onPick={setCustomer} /> : null}
    </section>
  );
}

function OverrideForm() {
  const t = useHardwareT();
  const [document, setDocument] = useState<DocumentKind>("quotation");
  const [customer, setCustomer] = useState<Ref | null>(null);
  const [products, setProducts] = useState<Ref[]>([]);
  const [reason, setReason] = useState("");
  const grant = async () => {
    try {
      await moqPost("/overrides", { document, customerId: customer?.id ?? null, productIds: products.map((each) => each.id), reason: reason.trim() });
      toast.success(t("wholesale.moq.overrideGiven", "Allowed for the next {document} (two hours)", { document: t(`wholesale.moq.documents.${document}`, document) }));
      setProducts([]);
      setReason("");
    } catch (error) {
      toast.error(describeApiError(error, t("wholesale.moq.saveFailed", "Not saved")));
    }
  };
  return (
    <section className="space-y-3 rounded-md border border-line p-3" data-testid="moq-override-form">
      <h2 className="text-body font-semibold">{t("wholesale.moq.overrideTitle", "Allow under the minimum")}</h2>
      <p className="text-small text-ink-2">{t("wholesale.moq.overrideHelp", "For the next document of this customer (none: a walk-in at the till), with a reason. It is written in the Activity log.")}</p>
      <div className="flex flex-wrap items-end gap-3">
        <NativeSelect aria-label={t("wholesale.moq.document", "Document")} value={document} onChange={(event) => setDocument(event.target.value as DocumentKind)}>
          <option value="quotation">{t("wholesale.moq.documents.quotation", "Quotation")}</option>
          <option value="sales_order">{t("wholesale.moq.documents.sales_order", "Sales order")}</option>
          <option value="sale">{t("wholesale.moq.documents.sale", "Till sale")}</option>
        </NativeSelect>
        <Input aria-label={t("wholesale.moq.reason", "Reason")} className="h-9 w-[320px]" placeholder={t("wholesale.moq.reason", "Reason")} value={reason} onChange={(event) => setReason(event.target.value)} />
      </div>
      <CustomerSearch label={t("wholesale.moq.customer", "Customer")} picked={customer} onPick={setCustomer} />
      <ProductSearch label={t("wholesale.moq.addProduct", "Add a product")} picked={null} onPick={(ref) => ref && !products.some((each) => each.id === ref.id) && setProducts([...products, ref])} />
      {products.length ? (
        <ul className="flex flex-wrap gap-2 text-small">
          {products.map((each) => (
            <li key={each.id} className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-1">
              {each.name}
              <Button type="button" variant="quiet" size="icon-sm" aria-label={t("wholesale.moq.remove", "Remove")} onClick={() => setProducts(products.filter((other) => other.id !== each.id))}>
                ×
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <Button size="sm" disabled={products.length === 0 || reason.trim().length < 3} onClick={() => void grant()}>
        {t("wholesale.moq.allow", "Allow")}
      </Button>
    </section>
  );
}

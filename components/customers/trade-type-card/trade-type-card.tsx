"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { useShell } from "@/components/shell/shell-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";

interface Word {
  key: string;
  label: string;
}
interface TradeTypes {
  on: boolean;
  vocabulary: Record<string, Word[]>;
  terms: Array<{ tradeType: string; label: string }>;
}
interface CustomerTradeType {
  customerId: string;
  tradeType: string | null;
  label: string | null;
}

/** The shop's vocabulary, its custom trades, and the customer's current trade. */
export function tradeTypeChoices(types: Pick<TradeTypes, "vocabulary" | "terms">, industry?: string, current?: CustomerTradeType | null): Word[] {
  const out = new Map<string, string>();
  const own = industry ? types.vocabulary[industry] : undefined;
  const lists = own?.length ? [own] : Object.values(types.vocabulary);
  for (const list of lists) for (const word of list) if (!out.has(word.key)) out.set(word.key, word.label);
  for (const own of types.terms) if (!out.has(own.tradeType)) out.set(own.tradeType, own.label);
  if (current?.tradeType && !out.has(current.tradeType)) out.set(current.tradeType, current.label ?? current.tradeType);
  return [...out].map(([key, label]) => ({ key, label }));
}

/**
 * BT A shared (D-774; 00-shared F3): the customer page's Trade type card (Settings → POS "Customer trade type"): the trade a
 * customer is in, apart from the group (a Dealer, a Contractor, a Garage), with the trade's credit terms applied on a tick.
 * Hidden while the switch is off.
 */
export function TradeTypeCard({ customerId, canEdit }: { customerId: string; canEdit: boolean }) {
  const t = useTranslations("btsh.tradeType");
  const [types, setTypes] = useState<TradeTypes | null>(null);
  const [current, setCurrent] = useState<CustomerTradeType | null>(null);
  const [choice, setChoice] = useState("");
  const [applyTerms, setApplyTerms] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    Promise.all([native(api.GET("/api/v1/trade-types")), native(api.GET("/api/v1/trade-types/customers/{customerId}", { params: { path: { customerId } } }))])
      .then(([all, own]) => {
        if (!live) return;
        setTypes(all as TradeTypes);
        setCurrent(own as CustomerTradeType);
        setChoice((own as CustomerTradeType).tradeType ?? "");
      })
      .catch(() => live && setTypes(null));
    return () => {
      live = false;
    };
  }, [customerId]);

  const { industry } = useShell();
  const choices = useMemo(() => (types ? tradeTypeChoices(types, industry, current) : []), [types, industry, current]);
  if (!types?.on || !current) return null;

  async function save() {
    setBusy(true);
    try {
      const saved = (await native(api.PUT("/api/v1/trade-types/customers/{customerId}", { params: { path: { customerId } }, body: { tradeType: choice || null, applyTerms } }))) as CustomerTradeType;
      setCurrent(saved);
      toast.success(t("saved"));
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="mt-4" data-trade-type-card="">
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-2">
        {canEdit ? (
          <>
            <NativeSelect aria-label={t("title")} className="w-52" value={choice} onChange={(event) => setChoice(event.target.value)}>
              <option value="">{t("none")}</option>
              {choices.map((word) => (
                <option key={word.key} value={word.key}>
                  {word.label}
                </option>
              ))}
            </NativeSelect>
            <Button type="button" variant={applyTerms ? "secondary" : "ghost"} aria-pressed={applyTerms} onClick={() => setApplyTerms(!applyTerms)}>
              {t("applyTerms")}
            </Button>
            <Button type="button" disabled={busy || (choice || null) === current.tradeType} onClick={() => void save()} data-save-trade-type="">
              {t("save")}
            </Button>
          </>
        ) : (
          <span className="text-small">{current.label ?? t("none")}</span>
        )}
      </CardContent>
    </Card>
  );
}

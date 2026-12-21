"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowDown } from "@/components/icons/i/arrow-down";
import { ArrowUp } from "@/components/icons/i/arrow-up";
import { Loader2 } from "@/components/icons/i/loader-2";
import { X } from "@/components/icons/i/x";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import Link from "@/components/language/link";
import { apiClient, describeApiError } from "@/lib/api/client";
import { RESTAURANT_LIMITS } from "@/lib/restaurant/restaurant-values";
import { RESTAURANT_PATHS, type ModifierGroup } from "@/lib/restaurant/restaurant-view";

/** rst-t2: posmic's lib/restaurant/restaurant-reads.ts read, here the card's own. */
export interface ProductModifiersRead {
  /** The groups the product offers, in order. */
  chosen: ModifierGroup[];
  /** Every switched-on group, to add from. */
  groups: ModifierGroup[];
}

/**
 * RST5 (D-330): a product's modifier groups, on its page for a business with the restaurant module: the
 * groups the till asks for when the product is sold, in the order it asks them. Saved on its own
 * (`PUT /products/:id/modifier-groups`), apart from the product's form: it changes no price of the product,
 * only what a line of it may add. A group switched off since stays listed until it is taken out.
 */
export function ProductModifierGroupsCard({ productId, initial }: { productId: string; initial: ProductModifiersRead }) {
  const t = useTranslations("restaurant.productModifiers");
  const [saved, setSaved] = useState<ModifierGroup[]>(initial.chosen);
  const [chosen, setChosen] = useState<ModifierGroup[]>(initial.chosen);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState("");

  const offered = useMemo(() => initial.groups.filter((group) => group.isActive && !chosen.some((each) => each.id === group.id)), [initial.groups, chosen]);
  const changed = saved.map((group) => group.id).join() !== chosen.map((group) => group.id).join();
  const full = chosen.length >= RESTAURANT_LIMITS.groupsPerProduct;

  const move = (from: number, to: number) =>
    setChosen((current) => {
      if (to < 0 || to >= current.length) return current;
      const next = [...current];
      const [group] = next.splice(from, 1);
      next.splice(to, 0, group!);
      return next;
    });

  async function save() {
    if (busy || !changed) return;
    setBusy(true);
    try {
      const answer = await apiClient.put<{ productId: string; groups: ModifierGroup[] }>(`/api/restaurant/modifiers/products/${productId}`, { groupIds: chosen.map((group) => group.id) });
      setSaved(answer.groups);
      setChosen(answer.groups);
      toast.success(t("saved"));
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="gap-2" data-product-modifiers={productId}>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {chosen.length === 0 ? <p className="text-small text-ink-3">{t("none")}</p> : null}
        <ol className="space-y-1.5">
          {chosen.map((group, index) => (
            <li key={group.id} className="flex items-center gap-1 rounded-control border px-2 py-1 text-small" data-product-group={group.name}>
              <span className="w-5 text-caption text-ink-3">{index + 1}.</span>
              <span className="min-w-0 flex-1 truncate">
                {group.name}
                {group.isActive ? null : <span className="ms-1 text-caption text-ink-3">({t("off")})</span>}
              </span>
              <Button type="button" size="icon" variant="quiet" className="size-7" aria-label={t("moveUp", { name: group.name })} disabled={busy || index === 0} onClick={() => move(index, index - 1)}>
                <ArrowUp className="size-3.5" />
              </Button>
              <Button type="button" size="icon" variant="quiet" className="size-7" aria-label={t("moveDown", { name: group.name })} disabled={busy || index === chosen.length - 1} onClick={() => move(index, index + 1)}>
                <ArrowDown className="size-3.5" />
              </Button>
              <Button type="button" size="icon" variant="quiet" className="size-7" aria-label={t("remove", { name: group.name })} disabled={busy} onClick={() => setChosen((current) => current.filter((each) => each.id !== group.id))}>
                <X className="size-3.5" />
              </Button>
            </li>
          ))}
        </ol>
        {offered.length > 0 && !full ? (
          <NativeSelect
            aria-label={t("add")}
            value={adding}
            disabled={busy}
            onChange={(event) => {
              const group = initial.groups.find((each) => each.id === event.target.value);
              if (group) setChosen((current) => [...current, group]);
              setAdding("");
            }}
          >
            <option value="">{t("add")}</option>
            {offered.map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
          </NativeSelect>
        ) : null}
        {initial.groups.length === 0 ? (
          <p className="text-caption text-ink-3">
            {t("noGroups")}{" "}
            <Link href={RESTAURANT_PATHS.modifiers} className="text-action-ink underline-offset-2 hover:underline">
              {t("manage")}
            </Link>
          </p>
        ) : null}
        {full ? <p className="text-caption text-ink-3">{t("full", { max: RESTAURANT_LIMITS.groupsPerProduct })}</p> : null}
        <div className="flex justify-end gap-2">
          {changed ? (
            <Button type="button" size="sm" variant="quiet" onClick={() => setChosen(saved)} disabled={busy}>
              {t("discard")}
            </Button>
          ) : null}
          <Button type="button" size="sm" onClick={() => void save()} disabled={busy || !changed} data-save-product-modifiers="">
            {busy ? <Loader2 className="size-4 animate-spin" /> : null}
            {t("save")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * rst-t2: the card as the product form shows it at a restaurant shop: it reads the product's groups and the switched-on
 * groups itself (`GET /api/restaurant/modifiers/products/:id`, `GET /api/restaurant/modifiers`); a refusal leaves it out.
 */
export function ProductModifierGroupsSection({ productId }: { productId: string }) {
  const [initial, setInitial] = useState<ProductModifiersRead | null>(null);
  useEffect(() => {
    let live = true;
    Promise.all([
      apiClient.get<{ productId: string; groups: ModifierGroup[] }>(`/api/restaurant/modifiers/products/${productId}`),
      apiClient.get<{ items: ModifierGroup[] }>("/api/restaurant/modifiers", { query: { limit: 100, active: "true" } }),
    ])
      .then(([product, list]) => {
        if (live) setInitial({ chosen: product.groups, groups: list.items });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [productId]);
  return initial ? <ProductModifierGroupsCard productId={productId} initial={initial} /> : null;
}

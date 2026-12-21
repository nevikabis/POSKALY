"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { ProductPicker } from "./product-picker";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import type { ProductRef } from "@/lib/electronics/models-view";

export const RELATION_KINDS = ["compatible_with", "supersedes", "superseded_by", "alternate"] as const;
export type RelationChoice = (typeof RELATION_KINDS)[number];
export const PART_NUMBER_KINDS = ["oem", "aftermarket", "old", "maker"] as const;
type PartNumberKind = (typeof PART_NUMBER_KINDS)[number];

interface RelationItem {
  id: string;
  name: string;
  sku: string | null;
  price: string | number;
  status: string;
  stockHere: string | number | null;
}
interface RelationLink {
  id: string;
  kind: "compatible_with" | "supersedes" | "alternate";
  note: string | null;
  product: RelationItem;
}
export interface ProductRelations {
  productId: string;
  productName: string;
  compatible: RelationLink[];
  alternates: RelationLink[];
  supersedes: RelationLink[];
  supersededBy: RelationLink | null;
  crossSell: RelationItem[];
  partNumbers: Array<{ id: string; kind: PartNumberKind; number: string; maker: string | null }>;
}

/**
 * The body a pick sends: "replaced by" is a supersession seen from the old part, so the picked product is the current one.
 * Pure (the screen test reads it).
 */
export function relationBody(productId: string, choice: RelationChoice, picked: string, note: string) {
  const trimmed = note.trim() || null;
  if (choice === "superseded_by") return { kind: "supersedes" as const, productId: picked, relatedProductId: productId, note: trimmed };
  return { kind: choice, productId, relatedProductId: picked, note: trimmed };
}

/**
 * BT A shared (D-774; 00-shared F4): the product page's Relations card: what it fits or works with, the old parts it
 * replaced and the part that replaced it, its alternates (OEM and aftermarket), its cross-sell suggestions (edited on the
 * Cross-sell card) and the numbers it is known by. Links are added one at a time and voided.
 */
export function RelationsCard({ initial, canEdit }: { initial: ProductRelations; canEdit: boolean }) {
  const t = useTranslations("btsh.relations");
  const [data, setData] = useState<ProductRelations>(initial);
  const [choice, setChoice] = useState<RelationChoice>("compatible_with");
  const [picked, setPicked] = useState<ProductRef[]>([]);
  const [note, setNote] = useState("");
  const [number, setNumber] = useState("");
  const [numberKind, setNumberKind] = useState<PartNumberKind>("oem");
  const [maker, setMaker] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await action();
      setData((await native(api.GET("/api/v1/product-relations/{productId}", { params: { path: { productId: data.productId }, query: {} } }))) as ProductRelations);
      toast.success(done);
      return true;
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const add = async () => {
    const target = picked[picked.length - 1];
    if (!target) return toast.error(t("pickFirst"));
    const ok = await run(() => native(api.POST("/api/v1/product-relations", { body: relationBody(data.productId, choice, target.id, note) })), t("added"));
    if (ok) {
      setPicked([]);
      setNote("");
    }
  };
  const voidLink = (id: string) => run(() => native(api.POST("/api/v1/product-relations/links/{id}/void", { params: { path: { id } } })), t("removed"));
  const addNumber = async () => {
    if (!number.trim()) return toast.error(t("numberFirst"));
    const ok = await run(
      () => native(api.POST("/api/v1/product-relations/{productId}/part-numbers", { params: { path: { productId: data.productId } }, body: { number: number.trim(), kind: numberKind, maker: maker.trim() || null } })),
      t("numberAdded"),
    );
    if (ok) {
      setNumber("");
      setMaker("");
    }
  };
  const voidNumber = (id: string) => run(() => native(api.POST("/api/v1/product-relations/part-numbers/{id}/void", { params: { path: { id } } })), t("removed"));

  const section = (title: string, links: RelationLink[], key: string) => (
    <div data-relations={key}>
      <div className="text-xs font-medium text-ink-3">{title}</div>
      {links.length === 0 ? (
        <p className="text-small text-ink-3">{t("none")}</p>
      ) : (
        <ul className="divide-y divide-line">
          {links.map((link) => (
            <li key={link.id} className="flex items-center gap-3 py-1 text-small">
              <span className="flex-1">
                {link.product.name}
                {link.product.sku ? <span className="ms-2 font-mono text-xs text-ink-3">{link.product.sku}</span> : null}
                {link.note ? <span className="ms-2 text-xs text-ink-3">{link.note}</span> : null}
              </span>
              {canEdit ? (
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void voidLink(link.id)}>
                  {t("remove")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  return (
    <Card data-relations-card="">
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {section(t("compatible"), data.compatible, "compatible")}
        {section(t("alternates"), data.alternates, "alternates")}
        {section(t("supersedes"), data.supersedes, "supersedes")}
        {section(t("supersededBy"), data.supersededBy ? [data.supersededBy] : [], "superseded-by")}
        <div data-relations="cross-sell">
          <div className="text-xs font-medium text-ink-3">{t("crossSell")}</div>
          <p className="text-small">{data.crossSell.map((item) => item.name).join(", ") || t("none")}</p>
        </div>

        {canEdit ? (
          <div className="space-y-2 rounded-lg border border-line p-3" data-relation-add="">
            <div className="flex flex-wrap items-center gap-2">
              <NativeSelect aria-label={t("kind")} className="w-48" value={choice} onChange={(event) => setChoice(event.target.value as RelationChoice)}>
                {RELATION_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {t(`kinds.${kind}`)}
                  </option>
                ))}
              </NativeSelect>
              <Input aria-label={t("note")} placeholder={t("note")} className="h-9 w-56" maxLength={200} value={note} onChange={(event) => setNote(event.target.value)} />
            </div>
            <ProductPicker label={t("pick")} picked={picked} onChange={(next) => setPicked(next.slice(-1))} exclude={[data.productId]} />
            <Button type="button" disabled={busy} onClick={() => void add()} data-add-relation="">
              {t("add")}
            </Button>
          </div>
        ) : null}

        <div data-part-numbers="">
          <div className="text-xs font-medium text-ink-3">{t("partNumbers")}</div>
          {data.partNumbers.length === 0 ? (
            <p className="text-small text-ink-3">{t("none")}</p>
          ) : (
            <ul className="divide-y divide-line">
              {data.partNumbers.map((each) => (
                <li key={each.id} className="flex items-center gap-3 py-1 text-small">
                  <span className="font-mono">{each.number}</span>
                  <span className="text-xs text-ink-3">{[t(`numberKinds.${each.kind}`), each.maker].filter(Boolean).join(" · ")}</span>
                  <span className="flex-1" />
                  {canEdit ? (
                    <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void voidNumber(each.id)}>
                      {t("remove")}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {canEdit ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Input aria-label={t("number")} placeholder={t("number")} className="h-9 w-48" maxLength={60} value={number} onChange={(event) => setNumber(event.target.value)} />
              <NativeSelect aria-label={t("numberKind")} className="w-40" value={numberKind} onChange={(event) => setNumberKind(event.target.value as PartNumberKind)}>
                {PART_NUMBER_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {t(`numberKinds.${kind}`)}
                  </option>
                ))}
              </NativeSelect>
              <Input aria-label={t("maker")} placeholder={t("maker")} className="h-9 w-40" maxLength={80} value={maker} onChange={(event) => setMaker(event.target.value)} />
              <Button type="button" variant="outline" disabled={busy} onClick={() => void addNumber()} data-add-number="">
                {t("addNumber")}
              </Button>
            </div>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { ProductPicker } from "@/components/jobs/job-pickers";
import { describeApiError } from "@/lib/api/client";
import { cPost, cPut, num, type CateringPackage } from "@/lib/catering/catering-api";

/**
 * BT C1 Catering (D-805): a menu package made or changed: its name, price per guest, fewest guests and description, and
 * its sections (each with the fewest and most dishes chosen) with the dishes offered: a product each, its portion per guest
 * (in the product's unit, for the cooking plan) and its extra price per guest (0: in the package). The bill item is made
 * with a new package (a service with no stock). Sections and dishes kept keep their ids.
 */

interface ItemDraft {
  id: string | null;
  productId: string;
  name: string;
  variantId: string | null;
  portionPerGuest: string;
  extraPrice: string;
}

interface SectionDraft {
  id: string | null;
  name: string;
  minChoose: string;
  maxChoose: string;
  items: ItemDraft[];
}

const digits = (value: string) => value.replace(/\D/g, "");
const decimal = (value: string) => value.replace(/[^\d.]/g, "");

export function PackageDialog({ pkg, onClose, onSaved }: { pkg: CateringPackage | null; onClose: () => void; onSaved: () => void }) {
  const t = useTranslations("catering.c1.packages.dialog");
  const [name, setName] = useState(pkg?.name ?? "");
  const [description, setDescription] = useState(pkg?.description ?? "");
  const [price, setPrice] = useState(pkg ? String(num(pkg.pricePerGuest)) : "");
  const [minGuests, setMinGuests] = useState(pkg ? String(pkg.minGuests) : "50");
  const [sections, setSections] = useState<SectionDraft[]>(
    pkg
      ? pkg.sections.map((section) => ({
          id: section.id,
          name: section.name,
          minChoose: String(section.minChoose),
          maxChoose: String(section.maxChoose),
          items: section.items.map((item) => ({ id: item.id, productId: item.productId, name: `${item.productName}${item.variantName ? ` (${item.variantName})` : ""}`, variantId: item.variantId, portionPerGuest: String(num(item.portionPerGuest)), extraPrice: String(num(item.extraPrice)) })),
        }))
      : [{ id: null, name: "", minChoose: "1", maxChoose: "1", items: [] }],
  );
  const [busy, setBusy] = useState(false);

  const setSection = (index: number, patch: Partial<SectionDraft>) => setSections(sections.map((section, at) => (at === index ? { ...section, ...patch } : section)));
  const setItem = (index: number, itemIndex: number, patch: Partial<ItemDraft>) => setSection(index, { items: sections[index]!.items.map((item, at) => (at === itemIndex ? { ...item, ...patch } : item)) });

  const save = async () => {
    setBusy(true);
    const body = {
      name: name.trim(),
      description: description.trim() || null,
      pricePerGuest: num(price),
      minGuests: Number(minGuests || 1),
      sections: sections.map((section) => ({
        id: section.id,
        name: section.name.trim(),
        minChoose: Number(section.minChoose || 0),
        maxChoose: Number(section.maxChoose || 1),
        items: section.items.map((item) => ({ id: item.id, productId: item.productId, variantId: item.variantId, portionPerGuest: num(item.portionPerGuest), extraPrice: num(item.extraPrice) })),
      })),
    };
    try {
      if (pkg) await cPut<CateringPackage>(`/packages/${pkg.id}`, body);
      else await cPost<CateringPackage>("/packages", body);
      toast.success(t("saved"));
      onSaved();
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{pkg ? t("titleEdit", { name: pkg.name }) : t("titleNew")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-small">
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="space-y-1 sm:col-span-3">
              <span className="text-ink-3">{t("name")}</span>
              <Input value={name} maxLength={120} onChange={(change) => setName(change.target.value)} />
            </label>
            <label className="space-y-1">
              <span className="text-ink-3">{t("pricePerGuest")}</span>
              <Input inputMode="decimal" value={price} onChange={(change) => setPrice(decimal(change.target.value))} />
            </label>
            <label className="space-y-1">
              <span className="text-ink-3">{t("minGuests")}</span>
              <Input inputMode="numeric" value={minGuests} onChange={(change) => setMinGuests(digits(change.target.value))} />
            </label>
            <label className="space-y-1 sm:col-span-3">
              <span className="text-ink-3">{t("description")}</span>
              <Input value={description} maxLength={1000} onChange={(change) => setDescription(change.target.value)} />
            </label>
          </div>
          {pkg ? <p className="text-caption text-ink-3">{t("billItem", { item: pkg.productName })}</p> : <p className="text-caption text-ink-3">{t("billItemNew")}</p>}
          {sections.map((section, index) => (
            <fieldset key={section.id ?? `new-${index}`} className="space-y-2 rounded-control border border-border p-3">
              <div className="flex flex-wrap items-end gap-2">
                <label className="space-y-1">
                  <span className="text-ink-3">{t("sectionName")}</span>
                  <Input className="w-48" value={section.name} maxLength={80} placeholder={t("sectionHint")} onChange={(change) => setSection(index, { name: change.target.value })} />
                </label>
                <label className="space-y-1">
                  <span className="text-ink-3">{t("minChoose")}</span>
                  <Input className="w-20" inputMode="numeric" value={section.minChoose} onChange={(change) => setSection(index, { minChoose: digits(change.target.value) })} />
                </label>
                <label className="space-y-1">
                  <span className="text-ink-3">{t("maxChoose")}</span>
                  <Input className="w-20" inputMode="numeric" value={section.maxChoose} onChange={(change) => setSection(index, { maxChoose: digits(change.target.value) })} />
                </label>
                <Button size="sm" variant="ghost" className="ms-auto" onClick={() => setSections(sections.filter((_, at) => at !== index))}>{t("removeSection")}</Button>
              </div>
              {section.items.map((item, itemIndex) => (
                <div key={item.id ?? `${item.productId}-${itemIndex}`} className="flex flex-wrap items-center gap-2 ps-2">
                  <span className="min-w-40">{item.name}</span>
                  <label className="flex items-center gap-1">
                    <span className="text-ink-3">{t("portion")}</span>
                    <Input className="w-24" inputMode="decimal" value={item.portionPerGuest} onChange={(change) => setItem(index, itemIndex, { portionPerGuest: decimal(change.target.value) })} />
                  </label>
                  <label className="flex items-center gap-1">
                    <span className="text-ink-3">{t("extraPrice")}</span>
                    <Input className="w-24" inputMode="decimal" value={item.extraPrice} onChange={(change) => setItem(index, itemIndex, { extraPrice: decimal(change.target.value) })} />
                  </label>
                  <Button size="sm" variant="ghost" onClick={() => setSection(index, { items: section.items.filter((_, at) => at !== itemIndex) })}>{t("removeDish")}</Button>
                </div>
              ))}
              <ProductPicker placeholder={t("addDish")} onPick={(product) => setSection(index, { items: [...section.items, { id: null, productId: product.id, name: product.name, variantId: null, portionPerGuest: "1", extraPrice: "0" }] })} />
            </fieldset>
          ))}
          {sections.length < 20 ? (
            <Button size="sm" variant="outline" onClick={() => setSections([...sections, { id: null, name: "", minChoose: "1", maxChoose: "1", items: [] }])}>{t("addSection")}</Button>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>{t("close")}</Button>
            <Button onClick={() => void save()} disabled={busy || !name.trim() || price === ""}>{t("save")}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

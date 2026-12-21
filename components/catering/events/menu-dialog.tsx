"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { ProductPicker } from "@/components/jobs/job-pickers";
import { describeApiError } from "@/lib/api/client";
import { cGet, cPut, money, num, type CateringEvent, type CateringPackage, type CateringSession } from "@/lib/catering/catering-api";

/**
 * BT C1 Catering (D-805): a session's menu: packages (priced per guest, a typed price for this session optional) with the
 * dishes chosen for each section between its fewest and most, and extras sold apart (an item, how many, the price of one).
 * The whole menu is sent at once and replaces the old one (the history keeps it); the total shows as it is chosen.
 */

interface PackageDraft {
  packageId: string;
  unitPrice: string;
  /** `sectionId|productId|variantId` chosen. */
  chosen: string[];
}

interface ExtraDraft {
  productId: string;
  name: string;
  qty: string;
  unitPrice: string;
  note: string;
}

const choiceKey = (sectionId: string, productId: string, variantId: string | null) => `${sectionId}|${productId}|${variantId ?? ""}`;

export function MenuDialog({ event, session, onClose, onDone, onStale }: { event: CateringEvent; session: CateringSession; onClose: () => void; onDone: (event: CateringEvent) => void; onStale: () => Promise<void> }) {
  const t = useTranslations("catering.c1.menu");
  const [catalogue, setCatalogue] = useState<CateringPackage[] | null>(null);
  const [packages, setPackages] = useState<PackageDraft[]>(() =>
    session.menu
      .filter((line) => line.kind === "package" && line.packageId)
      .map((line) => ({
        packageId: line.packageId!,
        unitPrice: line.unitPrice,
        chosen: session.menu.filter((dish) => dish.kind === "dish" && dish.packageId === line.packageId && dish.sectionId).map((dish) => choiceKey(dish.sectionId!, dish.productId, dish.variantId)),
      })),
  );
  const [extras, setExtras] = useState<ExtraDraft[]>(() => session.menu.filter((line) => line.kind === "extra").map((line) => ({ productId: line.productId, name: line.productName, qty: String(num(line.qty)), unitPrice: line.unitPrice, note: line.note ?? "" })));
  const [adding, setAdding] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    cGet<{ packages: CateringPackage[] }>("/packages", { includeArchived: "true" })
      .then((value) => setCatalogue(value.packages))
      .catch((error) => toast.error(describeApiError(error, t("loadFailed"))));
  }, [t]);

  const guests = session.guests;
  const pkgOf = (id: string) => catalogue?.find((entry) => entry.id === id);
  const total =
    packages.reduce((sum, draft) => {
      const pkg = pkgOf(draft.packageId);
      if (!pkg) return sum;
      const billed = Math.max(guests, pkg.minGuests);
      const extraPerGuest = draft.chosen.reduce((add, key) => {
        const [sectionId, productId, variantId] = key.split("|");
        const item = pkg.sections.find((section) => section.id === sectionId)?.items.find((entry) => entry.productId === productId && (entry.variantId ?? "") === (variantId ?? ""));
        return add + num(item?.extraPrice);
      }, 0);
      return sum + billed * num(draft.unitPrice || pkg.pricePerGuest) + guests * extraPerGuest;
    }, 0) + extras.reduce((sum, extra) => sum + num(extra.qty) * num(extra.unitPrice), 0);

  const toggle = (index: number, key: string, sectionMax: number, sectionId: string) =>
    setPackages(
      packages.map((draft, at) => {
        if (at !== index) return draft;
        if (draft.chosen.includes(key)) return { ...draft, chosen: draft.chosen.filter((entry) => entry !== key) };
        const inSection = draft.chosen.filter((entry) => entry.startsWith(`${sectionId}|`));
        // A section of one: the new dish replaces the old.
        const kept = sectionMax === 1 ? draft.chosen.filter((entry) => !entry.startsWith(`${sectionId}|`)) : inSection.length >= sectionMax ? null : draft.chosen;
        return kept === null ? draft : { ...draft, chosen: [...kept, key] };
      }),
    );

  const save = async () => {
    setBusy(true);
    try {
      const next = await cPut<CateringEvent>(`/sessions/${session.id}/menu`, {
        version: event.version,
        packages: packages.map((draft) => {
          const pkg = pkgOf(draft.packageId);
          const typed = draft.unitPrice.trim() !== "" && pkg && num(draft.unitPrice) !== num(pkg.pricePerGuest);
          return {
            packageId: draft.packageId,
            unitPrice: typed ? num(draft.unitPrice) : null,
            choices: draft.chosen.map((key) => {
              const [sectionId, productId, variantId] = key.split("|");
              return { sectionId, productId, variantId: variantId || null };
            }),
          };
        }),
        extras: extras.map((extra) => ({ productId: extra.productId, qty: num(extra.qty), unitPrice: num(extra.unitPrice), note: extra.note.trim() || null })),
      });
      toast.success(t("saved"));
      onDone(next);
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
      if ((error as { status?: number }).status === 409) await onStale();
    } finally {
      setBusy(false);
    }
  };

  const offered = (catalogue ?? []).filter((pkg) => pkg.status === "active" && !packages.some((draft) => draft.packageId === pkg.id));
  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("title", { name: session.name, guests })}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 text-small">
          {packages.map((draft, index) => {
            const pkg = pkgOf(draft.packageId);
            if (!pkg) return null;
            return (
              <section key={draft.packageId} className="space-y-2 rounded-control border border-border p-3">
                <header className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{pkg.name}</span>
                  <span className="text-ink-3">{t("perGuest", { price: money(pkg.pricePerGuest), min: pkg.minGuests })}</span>
                  <label className="ms-auto flex items-center gap-1">
                    <span className="text-ink-3">{t("priceHere")}</span>
                    <Input className="w-28" inputMode="decimal" value={draft.unitPrice} onChange={(change) => setPackages(packages.map((entry, at) => (at === index ? { ...entry, unitPrice: change.target.value.replace(/[^\d.]/g, "") } : entry)))} />
                  </label>
                  <Button size="sm" variant="ghost" onClick={() => setPackages(packages.filter((_, at) => at !== index))}>{t("remove")}</Button>
                </header>
                {pkg.sections.map((section) => {
                  const count = draft.chosen.filter((entry) => entry.startsWith(`${section.id}|`)).length;
                  return (
                    <fieldset key={section.id} className="space-y-1">
                      <legend className={count < section.minChoose ? "text-warning" : "text-ink-3"}>{t("section", { name: section.name, min: section.minChoose, max: section.maxChoose, count })}</legend>
                      {section.items.length === 0 ? <p className="text-caption text-ink-3">{t("noDishes")}</p> : null}
                      <div className="flex flex-wrap gap-3">
                        {section.items.map((item) => {
                          const key = choiceKey(section.id, item.productId, item.variantId);
                          return (
                            <label key={item.id} className="flex items-center gap-1">
                              <input type={section.maxChoose === 1 ? "radio" : "checkbox"} name={`${draft.packageId}-${section.id}`} checked={draft.chosen.includes(key)} onChange={() => toggle(index, key, section.maxChoose, section.id)} />
                              {item.productName}
                              {item.variantName ? ` (${item.variantName})` : ""}
                              {num(item.extraPrice) > 0 ? <span className="text-ink-3">{t("extraPrice", { price: money(item.extraPrice) })}</span> : null}
                            </label>
                          );
                        })}
                      </div>
                    </fieldset>
                  );
                })}
              </section>
            );
          })}
          {offered.length > 0 ? (
            <div className="flex items-center gap-2">
              <NativeSelect className="w-72" value={adding} onChange={(change) => setAdding(change.target.value)} aria-label={t("addPackage")}>
                <option value="">{t("choosePackage")}</option>
                {offered.map((pkg) => <option key={pkg.id} value={pkg.id}>{pkg.name}</option>)}
              </NativeSelect>
              <Button size="sm" variant="outline" disabled={!adding} onClick={() => { const pkg = pkgOf(adding); if (pkg) setPackages([...packages, { packageId: pkg.id, unitPrice: pkg.pricePerGuest, chosen: [] }]); setAdding(""); }}>
                {t("addPackage")}
              </Button>
            </div>
          ) : null}
          <section className="space-y-2">
            <h3 className="font-semibold">{t("extras")}</h3>
            {extras.map((extra, index) => (
              <div key={`${extra.productId}-${index}`} className="flex flex-wrap items-center gap-2">
                <span className="min-w-40">{extra.name}</span>
                <Input className="w-20" inputMode="decimal" aria-label={t("qty")} value={extra.qty} onChange={(change) => setExtras(extras.map((entry, at) => (at === index ? { ...entry, qty: change.target.value.replace(/[^\d.]/g, "") } : entry)))} />
                <span>×</span>
                <Input className="w-28" inputMode="decimal" aria-label={t("price")} value={extra.unitPrice} onChange={(change) => setExtras(extras.map((entry, at) => (at === index ? { ...entry, unitPrice: change.target.value.replace(/[^\d.]/g, "") } : entry)))} />
                <Input className="w-48" placeholder={t("note")} value={extra.note} maxLength={300} onChange={(change) => setExtras(extras.map((entry, at) => (at === index ? { ...entry, note: change.target.value } : entry)))} />
                <Button size="sm" variant="ghost" onClick={() => setExtras(extras.filter((_, at) => at !== index))}>{t("remove")}</Button>
              </div>
            ))}
            {extras.length < 50 ? <ProductPicker placeholder={t("addExtra")} onPick={(product) => setExtras([...extras, { productId: product.id, name: product.name, qty: "1", unitPrice: String(product.price), note: "" }])} /> : null}
          </section>
          <p className="text-end font-semibold tabular-nums">{t("total", { total: money(total) })}</p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>{t("close")}</Button>
            <Button onClick={() => void save()} disabled={busy || catalogue === null}>{t("save")}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

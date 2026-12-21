"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { renderBarcodeSvg } from "@/lib/barcode/render";
import { EmptyState } from "@/components/common/empty-state";
import { FormField } from "@/components/common/form-dialog";
import { PagePrimary } from "@/components/common/section-page";
import { Tag } from "@/components/icons/i/tag";
import { X } from "@/components/icons/i/x";
import { ProductPicker, useBranches, type PickedProduct } from "@/components/jobs/job-pickers";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { apPost, type ShelfLabel } from "@/lib/auto-parts/auto-parts-api";
import { useMoney } from "@/lib/format/use-money";

/**
 * BT P Auto Parts (D-777): the shelf/bin label template. Pick the parts and the branch; each label carries the bin where
 * the branch keeps it (large, for the shelf), the name, SKU, price, the vehicles it fits in a line and the barcode.
 * Printed from the browser (A4, 3 across), sorted by bin so a shelf's labels come out together.
 * POS-107 3D: the branch is chosen from the start; the parts are rows with how many labels each; one label shows as it will print and
 * "Print 12 labels" prints them all. The labels are read when the parts or the branch change, not by a button.
 */

const MOST_COPIES = 200;

function barcodeOf(value: string | null): string | null {
  if (!value) return null;
  try {
    return renderBarcodeSvg(value, { heightMm: 9, includeText: true, scale: 2 });
  } catch {
    return null;
  }
}

/** One label as it prints: the bin large, the name, the SKU and price, what it fits, its condition and the barcode. */
function LabelCard({ label }: { label: ShelfLabel }) {
  const t = useTranslations("autoParts.labels");
  const tc = useTranslations("autoParts.condition");
  const money = useMoney();
  const svg = useMemo(() => barcodeOf(label.barcode ?? label.sku), [label.barcode, label.sku]);
  return (
    <article className="break-inside-avoid rounded-card border border-border bg-card p-2 text-[11px] leading-tight text-ink">
      <p className="text-[20px] font-bold tracking-wide">{label.bin ?? t("noBin")}</p>
      <p className="font-semibold">{label.name}</p>
      <p>{[label.sku, money(label.price)].filter(Boolean).join(" · ")}</p>
      {label.fits ? <p className="text-ink-3">{t("fits", { list: label.fits })}</p> : null}
      {/* BT HP2 (D-750): the condition and the spec line (oil grade, tyre size, battery) from the part's specification. */}
      {label.condition || label.spec ? <p className="font-medium" data-label-spec="">{[label.condition ? tc(label.condition) : null, label.spec || null].filter(Boolean).join(" · ")}</p> : null}
      {svg ? <div className="mt-1 [&_svg]:h-10 [&_svg]:w-full" dangerouslySetInnerHTML={{ __html: svg }} /> : null}
    </article>
  );
}

export function LabelsSection() {
  const t = useTranslations("autoParts.labels");
  const branches = useBranches();
  const [branchId, setBranchId] = useState("");
  const [products, setProducts] = useState<PickedProduct[]>([]);
  const [copies, setCopies] = useState<Record<string, number>>({});
  const locationId = branchId || branches[0]?.id || "";
  const idsKey = products.map((product) => product.id).join(",");
  // Whose labels were read: another branch or list of parts reads as nothing yet (no reset inside the effect).
  const readKey = `${locationId}|${idsKey}`;
  const [read, setRead] = useState<{ key: string; labels: ShelfLabel[] | null; failure: unknown } | null>(null);
  const current = locationId && idsKey !== "" && read?.key === readKey ? read : null;
  const labels = current?.labels ?? null;
  const failure = current?.failure ?? null;

  useEffect(() => {
    if (!locationId || idsKey === "") return;
    let live = true;
    const key = `${locationId}|${idsKey}`;
    apPost<{ labels: ShelfLabel[] }>("/shelf-labels", { productIds: idsKey.split(","), locationId })
      .then((answer) => { if (live) setRead({ key, labels: answer.labels, failure: null }); })
      .catch((error: unknown) => { if (live) setRead({ key, labels: null, failure: error }); });
    return () => { live = false; };
  }, [locationId, idsKey]);

  const copiesOf = (productId: string) => copies[productId] ?? 1;
  const total = products.reduce((sum, product) => sum + copiesOf(product.id), 0);
  const sheet = (labels ?? []).flatMap((label) => Array.from({ length: copiesOf(label.productId) }, (_, copy) => ({ label, key: `${label.productId}-${copy}` })));
  const ready = labels !== null && labels.length > 0;
  const first = labels?.[0];

  return (
    <section className="space-y-4" data-testid="auto-parts-labels">
      <PagePrimary>{products.length > 0 ? <Button disabled={!ready} onClick={() => window.print()}>{t("printCount", { count: total })}</Button> : null}</PagePrimary>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] print:hidden">
        <Card>
          <CardHeader><CardTitle>{t("partsTitle")}</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-[14rem_minmax(0,1fr)]">
              <FormField id="auto-parts-labels-branch" label={t("branch")}>
                <NativeSelect id="auto-parts-labels-branch" value={locationId} onChange={(event) => setBranchId(event.target.value)}>
                  {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                </NativeSelect>
              </FormField>
              <FormField id="auto-parts-labels-part" label={t("addPart")}>
                <ProductPicker placeholder={t("findPart")} onPick={(product) => setProducts((list) => (list.some((item) => item.id === product.id) ? list : [...list, product]))} />
              </FormField>
            </div>
            {products.length === 0 ? (
              <EmptyState kind="empty" variant="inline" title={t("emptyTitle")} description={t("emptyText")} />
            ) : (
              <ul className="divide-y divide-border rounded-card border border-border" data-testid="auto-parts-label-parts">
                {products.map((product) => (
                  <li key={product.id} className="flex items-center gap-3 px-3 py-2">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-semibold text-ink">{product.name}</span>
                      {product.sku ? <span className="block truncate text-caption text-ink-3">{product.sku}</span> : null}
                    </span>
                    <Input
                      className="w-20 text-end"
                      aria-label={t("copiesOf", { name: product.name })}
                      inputMode="numeric"
                      value={String(copiesOf(product.id))}
                      onChange={(event) => setCopies((now) => ({ ...now, [product.id]: Math.min(MOST_COPIES, Math.max(1, Number(event.target.value.replace(/\D/g, "")) || 1)) }))}
                    />
                    <IconButton label={t("removePart", { name: product.name })} onClick={() => setProducts((list) => list.filter((item) => item.id !== product.id))}>
                      <X aria-hidden />
                    </IconButton>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>{t("previewTitle")}</CardTitle></CardHeader>
          <CardContent>
            {failure ? (
              <EmptyState kind="error" variant="inline" title={t("failed")} failure={failure} />
            ) : products.length === 0 ? (
              <EmptyState kind="empty" variant="inline" icon={<Tag />} title={t("previewEmpty")} />
            ) : first ? (
              <div className="space-y-2">
                <div className="max-w-[16rem]"><LabelCard label={first} /></div>
                <p className="text-small text-ink-2">{t("previewNote", { name: first.name, count: total })}</p>
              </div>
            ) : (
              <Skeleton className="h-28 w-64" />
            )}
          </CardContent>
        </Card>
      </div>
      <div className="hidden grid-cols-3 gap-1 print:grid" data-testid="auto-parts-label-sheet">
        {sheet.map(({ label, key }) => <LabelCard key={key} label={label} />)}
      </div>
    </section>
  );
}

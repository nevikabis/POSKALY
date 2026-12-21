"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar } from "@/components/common/filters-bar";
import { PagePrimary } from "@/components/common/section-page";
import { Package } from "@/components/icons/i/package";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { cGet, cPost, money, num, type CateringCan, type CateringPackage } from "@/lib/catering/catering-api";
import { PackageDialog } from "./package-dialog";

/**
 * BT C1 Catering (D-805): the menu packages: each with its price per guest, its fewest guests, its bill item and its
 * sections with the dishes offered (a portion per guest each, an extra price where there is one). catering.manage makes,
 * changes, archives and restores them; an archived one stays on the menus that have it.
 */
export function PackagesSection({ can }: { can: CateringCan }) {
  const t = useTranslations("catering.c1.packages");
  const [rows, setRows] = useState<CateringPackage[] | null>(null);
  const [archived, setArchived] = useState(false);
  const [editing, setEditing] = useState<CateringPackage | "new" | null>(null);

  const load = useCallback(() => {
    cGet<{ packages: CateringPackage[] }>("/packages", { includeArchived: archived ? "true" : undefined })
      .then((value) => setRows(value.packages))
      .catch((error) => toast.error(describeApiError(error, t("loadFailed"))));
  }, [archived, t]);

  useEffect(() => {
    load();
  }, [load]);

  const setStatus = async (pkg: CateringPackage, status: "active" | "archived") => {
    try {
      await cPost<CateringPackage>(`/packages/${pkg.id}/status`, { status });
      toast.success(status === "archived" ? t("archived") : t("restored"));
      load();
    } catch (error) {
      toast.error(describeApiError(error, t("statusFailed")));
    }
  };

  return (
    <section className="space-y-4 text-small" data-testid="catering-packages">
      <PagePrimary>{can.manage ? <Button onClick={() => setEditing("new")}>{t("new")}</Button> : null}</PagePrimary>
      <FiltersBar>
        <label className="flex items-center gap-2 text-small text-ink-2">
          <Checkbox checked={archived} onCheckedChange={setArchived} />
          {t("showArchived")}
        </label>
      </FiltersBar>
      {rows && rows.length === 0 ? <EmptyState kind="empty" icon={<Package />} title={t("none")} /> : null}
      <div className="grid gap-3 md:grid-cols-2">
        {(rows ?? []).map((pkg) => (
          <article key={pkg.id} className={`space-y-2 rounded-control border border-border p-3 ${pkg.status === "archived" ? "opacity-60" : ""}`}>
            <header className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{pkg.name}</span>
              {pkg.status === "archived" ? <Badge variant="neutral">{t("archivedBadge")}</Badge> : null}
              <span className="ms-auto tabular-nums">{t("perGuest", { price: money(pkg.pricePerGuest) })}</span>
            </header>
            <p className="text-ink-3">{t("facts", { min: pkg.minGuests, item: pkg.productName })}</p>
            {pkg.description ? <p className="text-ink-3">{pkg.description}</p> : null}
            <ul className="space-y-1">
              {pkg.sections.map((section) => (
                <li key={section.id}>
                  <span className="font-medium">{t("section", { name: section.name, min: section.minChoose, max: section.maxChoose })}</span>
                  <span className="text-ink-3">
                    {" "}
                    {section.items.length
                      ? section.items.map((item) => `${item.productName}${item.variantName ? ` (${item.variantName})` : ""}${num(item.extraPrice) > 0 ? ` +${money(item.extraPrice)}` : ""}`).join(", ")
                      : t("noDishes")}
                  </span>
                </li>
              ))}
            </ul>
            {can.manage ? (
              <footer className="flex gap-2">
                {pkg.status === "active" ? <Button size="sm" variant="outline" onClick={() => setEditing(pkg)}>{t("edit")}</Button> : null}
                {pkg.status === "active" ? (
                  <Button size="sm" variant="ghost" onClick={() => void setStatus(pkg, "archived")}>{t("archive")}</Button>
                ) : (
                  <Button size="sm" variant="ghost" onClick={() => void setStatus(pkg, "active")}>{t("restore")}</Button>
                )}
              </footer>
            ) : null}
          </article>
        ))}
      </div>
      {editing ? (
        <PackageDialog
          pkg={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      ) : null}
    </section>
  );
}

"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { PagePrimary } from "@/components/common/section-page";
import { ImageIcon } from "@/components/icons/i/image-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useDebouncedValue } from "@/lib/auto-parts/use-debounced-value";
import { useAutoPartsRead } from "@/lib/auto-parts/use-auto-parts-read";
import type { AutoPartsCan } from "./auto-parts-page";
import { DiagramEditorDialog, DiagramViewDialog } from "./diagram-dialogs";

/**
 * BT P Auto Parts (D-777): exploded diagrams. A drawing (an uploaded image) for a vehicle model or none, with numbered hotspots
 * placed by a click on the drawing (kept in percent, so they stay put at any size), each pointing at a part. Viewing: a tap on a
 * number shows the part, its price and stock. Hotspots are saved whole.
 * POS-107 3D: the diagrams are cards with their picture, three across; one opens to be looked at, and the editor is a wide dialog of its own.
 */

export interface DiagramCard {
  id: string;
  title: string;
  imageUrl: string;
  vehicleModel: { id: string; label: string } | null;
  status: "active" | "archived";
}

export function DiagramsSection({ can }: { can: AutoPartsCan }) {
  const t = useTranslations("autoParts.diagrams");
  const [word, setWord] = useState("");
  const q = useDebouncedValue(word.trim().toLowerCase());
  const { data, failure, reload } = useAutoPartsRead<{ diagrams: DiagramCard[] }>("/diagrams");
  const [viewing, setViewing] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | "new" | null>(null);

  const all = data?.diagrams ?? null;
  const cards = all && (q ? all.filter((card) => [card.title, card.vehicleModel?.label].some((text) => text?.toLowerCase().includes(q))) : all);
  const searching = word.trim() !== "";

  return (
    <section className="space-y-4" data-testid="auto-parts-diagrams">
      <PagePrimary>{can.editCatalogue ? <Button onClick={() => setEditing("new")}>{t("add")}</Button> : null}</PagePrimary>
      {all && all.length > 0 ? (
        <FiltersBar onClear={searching ? () => setWord("") : undefined}>
          <SearchField label={t("search")} value={word} onChange={setWord} />
        </FiltersBar>
      ) : null}
      {failure ? (
        <EmptyState kind="error" title={t("loadFailed")} failure={failure} onRetry={() => void reload()} retryLabel={t("retry")} />
      ) : cards && cards.length === 0 ? (
        searching ? (
          <EmptyState kind="filtered" title={t("noneTitle")} primary={<Button variant="secondary" onClick={() => setWord("")}>{t("clearFilters")}</Button>} />
        ) : (
          <EmptyState kind="empty" icon={<ImageIcon />} title={t("emptyTitle")} description={t("emptyText")} primary={can.editCatalogue ? <Button onClick={() => setEditing("new")}>{t("add")}</Button> : undefined} />
        )
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" aria-busy={!cards}>
          {cards ? cards.map((card) => (
            <li key={card.id}>
              <button
                type="button"
                data-testid="auto-parts-diagram-card"
                className="group block w-full overflow-hidden rounded-card border border-border bg-card text-start shadow-card outline-none transition-colors hover:bg-subtle focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => setViewing(card.id)}
              >
                <span className="block aspect-[4/3] bg-subtle">
                  {/* eslint-disable-next-line @next/next/no-img-element -- shop-uploaded diagram thumbnail */}
                  <img src={card.imageUrl} alt="" loading="lazy" className="size-full object-contain" />
                </span>
                <span className="block space-y-0.5 border-t border-border p-3">
                  <span className="flex items-center justify-between gap-2">
                    <span className="block min-w-0 truncate text-body font-semibold text-ink">{card.title}</span>
                    {card.status === "archived" ? <Badge variant="neutral">{t("archived")}</Badge> : null}
                  </span>
                  <span className="block truncate text-caption text-ink-3">{card.vehicleModel?.label ?? t("anyModel")}</span>
                </span>
              </button>
            </li>
          )) : Array.from({ length: 3 }, (_, index) => <li key={index}><Skeleton className="h-56 w-full rounded-card" /></li>)}
        </ul>
      )}
      {viewing ? <DiagramViewDialog id={viewing} can={can} onClose={() => setViewing(null)} onEdit={() => { setEditing(viewing); setViewing(null); }} /> : null}
      {editing ? <DiagramEditorDialog id={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={(id) => { setEditing(null); void reload(); setViewing(id); }} /> : null}
    </section>
  );
}

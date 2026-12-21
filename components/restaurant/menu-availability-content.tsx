"use client";

import { useCallback, useEffect, useState } from "react";
import { Ban } from "@/components/icons/i/ban";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { Plus } from "@/components/icons/i/plus";
import { Search } from "@/components/icons/i/search";
import { Undo2 } from "@/components/icons/i/undo-2";
import { WifiOff } from "@/components/icons/i/wifi-off";
import { useLocale, useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { IconTile } from "@/components/common/icon-tile";
import { PageShell } from "@/components/common/page-shell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { useBranchChanges } from "@/hooks/use-branch-changes";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { BranchChoice, SoldOut } from "@/lib/restaurant/restaurant-view";
import { isMidnightIn } from "@/lib/restaurant/midnight";
import { NoBranch, ReadRefused, RestaurantPageHeader } from "./restaurant-page-header";

const SOLD_OUT = "/api/restaurant/kitchen/sold-out";
/** A branch has a few dozen items sold out at most: one page of the most the route gives. */
const SOLD_OUT_PAGE = 200;

/** An item found by the search: its id and name. */
interface ItemChoice {
  id: string;
  name: string;
}

/**
 * CG-08 (D-460): Restaurant → Menu availability, per branch: the items sold out today (the kitchen's or a manager's marks,
 * from the kitchen display, a till or here), each with when it was marked and until when. Clear puts one on sale again;
 * "Mark sold out" finds an item by name and marks it until the end of the branch's service day (the kitchen or a
 * manager; stock is not changed). Marks made elsewhere show here within a few seconds (the branch's change counter, D6).
 *
 * Posmic's page also sets menu hours (a category's or an item's windows): menu windows are not in this release
 * (docs/port-v1.1/PLAN.md §2), so that card and the till's off-menu rule are not here.
 */
export function MenuAvailabilityContent({ branches, branch, timeZone }: { branches: readonly BranchChoice[]; branch: BranchChoice | null; timeZone: string }) {
  const t = useTranslations("restaurant.menuPage");
  const locale = useLocale();
  const [soldOut, setSoldOut] = useState<SoldOut[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [marking, setMarking] = useState(false);
  const branchId = branch?.id ?? null;

  const reload = useCallback(async () => {
    if (!branchId) return;
    try {
      const page = await apiClient.get<{ items: SoldOut[] }>(SOLD_OUT, { query: { locationId: branchId, limit: SOLD_OUT_PAGE } });
      setSoldOut(page.items);
      setFailure(null);
    } catch (error) {
      // A list already read stands as it was and the next change reads it again; one never read says what failed.
      setSoldOut((current) => current ?? []);
      setFailure((current) => current ?? describeApiError(error, t("loadFailed")));
    }
  }, [branchId, t]);

  // The list is read as the page opens, whatever the counter does: a page whose first poll fails must not stay a skeleton. Marks
  // made elsewhere (the kitchen display, a till) follow with the counter, whose first answer reads the list once more, so a
  // mark made between the first read and the first answer is not missed.
  useEffect(() => {
    void reload();
  }, [reload]);
  const { live } = useBranchChanges(branchId, () => void reload());

  const clear = async (item: SoldOut) => {
    setBusy(true);
    try {
      await apiClient.post(`${SOLD_OUT}/${item.id}/clear`);
      toast.success(t("cleared", { name: item.name }));
      await reload();
    } catch (error) {
      toast.error(describeApiError(error, t("clearFailed")));
    } finally {
      setBusy(false);
    }
  };

  const mark = async (item: ItemChoice) => {
    if (!branchId) return;
    setBusy(true);
    try {
      await apiClient.post(SOLD_OUT, { locationId: branchId, productId: item.id });
      toast.success(t("marked", { name: item.name }));
      setMarking(false);
      await reload();
    } catch (error) {
      toast.error(describeApiError(error, t("markFailed")));
    } finally {
      setBusy(false);
    }
  };

  const timeOf = (instant: string) => {
    try {
      return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(instant));
    } catch {
      return instant.slice(11, 16);
    }
  };

  const header = <RestaurantPageHeader title={t("title")} description={t("description")} branches={branches} branch={branch} />;
  if (!branch) {
    return (
      <PageShell width="form">
        {header}
        <NoBranch choose={branches.length > 1} />
      </PageShell>
    );
  }

  return (
    <PageShell width="form" data-menu-availability={branch.id}>
      {header}

      {live ? null : (
        <p role="status" className="flex items-center gap-2 rounded-control bg-status-warning-soft px-4 py-3 text-small font-medium text-status-warning-ink" data-menu-not-live="">
          <WifiOff className="size-4 shrink-0" aria-hidden />
          {t("notLive")}
        </p>
      )}

      <Card data-sold-out-card="">
        {/* On a phone the words take the full width and the button sits under them; side by side from sm. */}
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1 space-y-1">
            <CardTitle className="flex items-center gap-2">
              <IconTile icon={<Ban />} size="sm" />
              {t("soldOut.title")}
            </CardTitle>
            <CardDescription>{t("soldOut.intro")}</CardDescription>
          </div>
          <Button type="button" disabled={busy} onClick={() => setMarking(true)} data-mark-sold-out="" className="self-start sm:shrink-0">
            <Plus className="size-4" />
            {t("soldOut.mark")}
          </Button>
        </CardHeader>
        <CardContent>
          {failure ? (
            <div className="space-y-3" data-sold-out-failed="">
              <ReadRefused message={failure} />
              <Button type="button" variant="secondary" size="sm" onClick={() => void reload()}>
                {t("retry")}
              </Button>
            </div>
          ) : null}
          {soldOut === null ? (
            <div className="space-y-3 [&_[data-slot=skeleton]]:animate-none" aria-busy="true" data-sold-out-loading="">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : null}
          {soldOut && soldOut.length === 0 && !failure ? <EmptyState kind="empty" icon={<CircleCheck />} tone="success" size="sm" title={t("soldOut.empty")} /> : null}
          <ul className="divide-y">
            {(soldOut ?? []).map((item) => (
              <li key={item.id} className="flex items-center gap-3 py-2.5" data-sold-out-item={item.name}>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-ink" title={item.name}>
                    {item.name}
                  </p>
                  <p className="text-caption text-ink-3">{isMidnightIn(item.until, timeZone) ? t("soldOut.sinceUntilMidnight", { time: timeOf(item.markedAt) }) : t("soldOut.since", { time: timeOf(item.markedAt), until: timeOf(item.until) })}</p>
                </div>
                <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void clear(item)} data-clear-sold-out={item.name}>
                  <Undo2 className="size-4" />
                  {t("soldOut.clear")}
                </Button>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      {marking ? <ItemPickerDialog branchId={branch.id} busy={busy} onCancel={() => setMarking(false)} onPick={(item) => void mark(item)} /> : null}
    </PageShell>
  );
}

/** An item found by name, for "Mark sold out": the products on sale at the branch that are not sold out already. */
function ItemPickerDialog({ branchId, busy, onCancel, onPick }: { branchId: string; busy: boolean; onCancel: () => void; onPick: (item: ItemChoice) => void }) {
  const t = useTranslations("restaurant.menuPage");
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<ItemChoice[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    // The search follows the typing: it asks once typing pauses, so each key does not cost a request.
    const timer = window.setTimeout(() => {
      setLoading(true);
      apiClient
        .get<{ items: ItemChoice[] }>(`${SOLD_OUT}/items`, { query: { locationId: branchId, limit: 20, search: search.trim() } })
        .then((answer) => {
          if (!live) return;
          setItems(answer.items);
          setFailed(null);
        })
        .catch((error: unknown) => {
          if (!live) return;
          setItems([]);
          setFailed(describeApiError(error, t("searchFailed")));
        })
        .finally(() => live && setLoading(false));
    }, 250);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [branchId, search, t]);
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onCancel()}>
      <DialogContent className="sm:max-w-md" data-item-picker="">
        <DialogHeader>
          <DialogTitle>{t("soldOut.markTitle")}</DialogTitle>
          <DialogDescription>{t("soldOut.markDescription")}</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <Input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t("search")} aria-label={t("search")} className="ps-9" autoFocus />
        </div>
        {failed ? <ReadRefused message={failed} /> : null}
        <ul className="max-h-72 space-y-1 overflow-y-auto" aria-busy={loading}>
          {items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                disabled={busy}
                onClick={() => onPick(item)}
                className="min-h-11 w-full rounded-control border border-border px-3 py-2 text-start text-small text-ink hover:bg-subtle disabled:opacity-50"
                data-pick-item={item.name}
              >
                {item.name}
              </button>
            </li>
          ))}
          {!loading && !failed && items.length === 0 ? <li className="py-6 text-center text-small text-ink-3">{t("noItems")}</li> : null}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

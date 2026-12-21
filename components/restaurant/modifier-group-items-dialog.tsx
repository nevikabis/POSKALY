"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Search } from "@/components/icons/i/search";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { EVERY_PAGE_MAX_PAGES, everyPageOf } from "@/lib/api/every-page";
import { inCalls, itemChanges, type ItemChoice } from "@/lib/restaurant/modifier-items";
import { restaurantApi } from "@/lib/restaurant/restaurant-client";
import type { CategoryChoice, ModifierGroup } from "@/lib/restaurant/restaurant-view";

/** S0-REDS (D-381, D-383): the checklist reads every page of the list, at most EVERY_PAGE_MAX_PAGES pages of this many. */
const PAGE_LIMIT = 200;
const LIST_LIMIT = PAGE_LIMIT * EVERY_PAGE_MAX_PAGES;

/**
 * RST13 (RG-08, D-371): Restaurant → Modifiers → "Add to items": put a group on many items at once, or take it
 * off. A category narrows the checklist (with the categories under it), a search narrows it further; the items
 * that offer the group start ticked. "Whole category" puts the group on every item of the category in one call.
 * Saving sends only what changed. A gift card and an item already at its most groups are skipped and said so.
 */
export function ModifierGroupItemsDialog({
  open,
  onOpenChange,
  group,
  categories,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  group: ModifierGroup | null;
  categories: readonly CategoryChoice[];
  /** The group's count of items after the change. */
  onSaved: (groupId: string, productCount: number) => void;
}) {
  const t = useTranslations("restaurant.modifiers.items");
  const [categoryId, setCategoryId] = useState("");
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<ItemChoice[]>([]);
  const [more, setMore] = useState(false);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    if (!open) return;
    setCategoryId("");
    setSearch("");
  }, [open, group?.id]);

  useEffect(() => {
    if (!open || !group) return;
    const id = ++request.current;
    setLoading(true);
    const timer = setTimeout(() => {
      everyPageOf((cursor) =>
        restaurantApi.modifierGroupItems(group.id, { limit: PAGE_LIMIT, ...(cursor ? { cursor } : {}), ...(categoryId ? { categoryId } : {}), ...(search.trim() ? { search: search.trim() } : {}) }),
      )
        .then((answer) => {
          if (request.current !== id) return;
          setItems(answer.items);
          setMore(answer.more);
          setTicked(new Set(answer.items.filter((item) => item.offered).map((item) => item.id)));
        })
        .catch((error: unknown) => {
          if (request.current === id) toast.error(describeApiError(error, t("loadFailed")));
        })
        .finally(() => {
          if (request.current === id) setLoading(false);
        });
    }, 200);
    return () => clearTimeout(timer);
  }, [open, group, categoryId, search, t]);

  const changes = useMemo(() => itemChanges(items, ticked), [items, ticked]);
  const changed = changes.attach.length + changes.detach.length;
  const activeCategories = categories.filter((category) => category.isActive);

  function tick(id: string, on: boolean) {
    setTicked((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function send(body: { action: "attach" | "detach"; productIds?: string[]; categoryId?: string }) {
    if (!group) return null;
    return restaurantApi.setModifierGroupItems(group.id, body);
  }

  function report(skipped: { name: string; reason: "gift_card" | "full" }[]) {
    if (skipped.length === 0) return;
    const names = skipped.slice(0, 5).map((item) => item.name).join(", ");
    toast.warning(t("skipped", { count: skipped.length, names }));
  }

  async function save() {
    if (!group || busy || changed === 0) return;
    setBusy(true);
    try {
      let count: number | null = null;
      const skipped: { name: string; reason: "gift_card" | "full" }[] = [];
      for (const ids of inCalls(changes.attach)) {
        const answer = await send({ action: "attach", productIds: ids });
        if (answer) {
          count = answer.productCount;
          skipped.push(...answer.skipped);
        }
      }
      for (const ids of inCalls(changes.detach)) {
        const answer = await send({ action: "detach", productIds: ids });
        if (answer) count = answer.productCount;
      }
      report(skipped);
      if (count !== null) onSaved(group.id, count);
      toast.success(t("saved", { count: changed }));
      onOpenChange(false);
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  async function wholeCategory() {
    if (!group || busy || !categoryId) return;
    setBusy(true);
    try {
      const answer = await send({ action: "attach", categoryId });
      if (answer) {
        report(answer.skipped);
        onSaved(group.id, answer.productCount);
        toast.success(t("saved", { count: answer.changed }));
      }
      onOpenChange(false);
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-group-items-dialog="">
        <DialogHeader>
          <DialogTitle>{t("title", { name: group?.name ?? "" })}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="group-items-category">{t("category")}</Label>
              <NativeSelect id="group-items-category" value={categoryId} onChange={(event) => setCategoryId(event.target.value)} disabled={busy}>
                <option value="">{t("allCategories")}</option>
                {activeCategories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1">
              <Label htmlFor="group-items-search">{t("search")}</Label>
              <div className="relative">
                <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
                <Input id="group-items-search" type="search" className="ps-8" value={search} onChange={(event) => setSearch(event.target.value)} disabled={busy} />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 text-caption text-ink-3">
            <span>{t("ticked", { count: ticked.size, total: items.length })}</span>
            <span className="flex gap-2">
              <button type="button" className="underline-offset-2 hover:underline" disabled={busy || items.length === 0} onClick={() => setTicked(new Set(items.map((item) => item.id)))}>
                {t("tickAll")}
              </button>
              <button type="button" className="underline-offset-2 hover:underline" disabled={busy || ticked.size === 0} onClick={() => setTicked(new Set())}>
                {t("clearAll")}
              </button>
            </span>
          </div>

          <ul className="max-h-72 space-y-1 overflow-y-auto rounded-control border p-2" aria-busy={loading} data-group-items="">
            {loading && items.length === 0 ? (
              <li className="flex justify-center py-6">
                <Loader2 className="size-4 animate-spin text-ink-3" />
              </li>
            ) : null}
            {!loading && items.length === 0 ? <li className="py-6 text-center text-caption text-ink-3">{t("none")}</li> : null}
            {items.map((item) => (
              <li key={item.id}>
                <label className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-small hover:bg-subtle" data-item={item.name}>
                  <Checkbox checked={ticked.has(item.id)} onCheckedChange={(value) => tick(item.id, value === true)} disabled={busy} />
                  <span className="truncate">{item.name}</span>
                </label>
              </li>
            ))}
          </ul>
          {more ? <p className="text-caption text-ink-3">{t("more", { count: LIST_LIMIT })}</p> : null}
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          {categoryId ? (
            <Button type="button" variant="secondary" onClick={() => void wholeCategory()} disabled={busy} data-whole-category="">
              {t("wholeCategory")}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button type="button" variant="quiet" onClick={() => onOpenChange(false)} disabled={busy}>
              {t("cancel")}
            </Button>
            <Button type="button" onClick={() => void save()} disabled={busy || changed === 0} data-save-items="">
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              {t("save", { count: changed })}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

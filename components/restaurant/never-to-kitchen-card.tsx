"use client";

import { useMemo, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Search } from "@/components/icons/i/search";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { isRestaurantSettingsConflict, saveRestaurantSection } from "@/lib/restaurant/restaurant-settings-save";
import type { CategoryChoice } from "@/lib/restaurant/restaurant-view";
import { categoriesToPick } from "@/lib/restaurant/station-draft";

/**
 * RST10 (D-348, RG-05): "Never to the kitchen", the categories whose items make no kitchen ticket (a bottle of water,
 * packaged snacks), whatever station makes the category and whether the item is rung up at the counter or ordered at
 * a table; such an item never holds a bill up as "not sent". The list is Settings → Restaurant's
 * `noKitchenCategories`: this page reads it with the settings document and saves it as that section's (so it takes the
 * Restaurant settings right, and a role without it is told so instead of being shown an empty list).
 */
export function NeverToKitchenCard({
  categories,
  initial,
  version,
  onSaved,
}: {
  categories: readonly CategoryChoice[];
  initial: readonly string[] | null;
  /** The Restaurant section's fingerprint the page read: the save is refused when someone else changed it since. */
  version: string | null;
  onSaved: (ids: string[], version: string | null) => void;
}) {
  const t = useTranslations("restaurant.stations.never");
  const [saved, setSaved] = useState<string[]>(() => [...(initial ?? [])]);
  const [chosen, setChosen] = useState<string[]>(() => [...(initial ?? [])]);
  const [search, setSearch] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  const shown = useMemo(() => categoriesToPick(categories, chosen, search), [categories, chosen, search]);
  const dirty = chosen.length !== saved.length || chosen.some((id) => !saved.includes(id));

  if (initial === null) {
    return (
      <Card data-never-to-kitchen="unavailable">
        <CardContent className="space-y-1 px-4">
          <h2 className="font-medium">{t("title")}</h2>
          <p className="text-small text-ink-3">{t("unavailable")}</p>
        </CardContent>
      </Card>
    );
  }

  const toggle = (id: string, on: boolean) => setChosen((current) => (on ? (current.includes(id) ? current : [...current, id]) : current.filter((each) => each !== id)));

  const save = async () => {
    setIsSaving(true);
    try {
      const nextVersion = await saveRestaurantSection({ noKitchenCategories: chosen }, version);
      setSaved([...chosen]);
      onSaved([...chosen], nextVersion);
      toast.success(t("saved"));
    } catch (error) {
      toast.error(isRestaurantSettingsConflict(error) ? t("conflict") : describeApiError(error, t("saveFailed")));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Card data-never-to-kitchen={chosen.length}>
      <CardContent className="space-y-3 px-4">
        <div className="space-y-1">
          <h2 className="font-medium">{t("title")}</h2>
          <p className="text-small text-ink-3">{t("description")}</p>
          <p className="text-caption text-ink-3" role="status">
            {chosen.length > 0 ? t("count", { count: chosen.length }) : t("none")}
          </p>
        </div>
        {categories.length > 8 ? (
          <div className="relative max-w-xs">
            <Search className="pointer-events-none absolute start-2.5 top-2.5 size-4 text-ink-3" />
            <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t("search")} aria-label={t("search")} className="ps-8" />
          </div>
        ) : null}
        <ul className="grid max-h-64 gap-1 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((category) => (
            <li key={category.id}>
              <label className="flex cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 text-small hover:bg-subtle" data-category={category.name}>
                <Checkbox checked={chosen.includes(category.id)} onCheckedChange={(value) => toggle(category.id, value === true)} />
                <span className="truncate">{category.name}</span>
              </label>
            </li>
          ))}
          {shown.length === 0 ? <li className="px-2 text-small text-ink-3">{t("noMatch")}</li> : null}
        </ul>
        <div className="flex justify-end">
          <Button type="button" variant={dirty ? "primary" : "outline"} onClick={() => void save()} disabled={!dirty || isSaving} data-save-never="">
            {isSaving ? <Loader2 className="size-4 animate-spin" /> : null}
            {t("save")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

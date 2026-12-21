"use client";

import { useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { MapPinned } from "@/components/icons/i/map-pinned";
import { Plus } from "@/components/icons/i/plus";
import { Power } from "@/components/icons/i/power";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { restaurantApi } from "@/lib/restaurant/restaurant-client";
import type { RestaurantFloor } from "@/lib/restaurant/restaurant-view";

type Section = NonNullable<RestaurantFloor["sections"]>[number];

/**
 * CG-47 (D-500): Restaurant → Floor plan's sections editor, under a floor's plan: the floor's tables grouped for service
 * ("Terrace", "Hall A"). A section is added with a name, renamed, switched off or on (never deleted: past tabs name it),
 * and given its tables by ticking them (a table is in one section at most: ticking one here takes it from another).
 * Each change is saved as it is made (`restaurant.manage`), then the plan is read again.
 */
export function SectionsCard({ floor, onSaved, bare = false }: { floor: RestaurantFloor; onSaved: () => void; /** L10: drawn without its own card (inside the editor's inspector panel). */ bare?: boolean }) {
  const t = useTranslations("restaurant.sections");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const sections = floor.sections ?? [];
  const tables = floor.tables.filter((table) => table.isActive);

  async function run(key: string, work: () => Promise<unknown>, failure: string) {
    setBusy(key);
    try {
      await work();
      onSaved();
    } catch (error) {
      toast.error(describeApiError(error, failure));
    } finally {
      setBusy(null);
    }
  }

  const add = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    void run("add", async () => {
      await restaurantApi.createSection({ floorId: floor.id, name: trimmed });
      setName("");
    }, t("saveFailed"));
  };
  const change = (section: Section, body: { name?: string; isActive?: boolean; tableIds?: string[] }) =>
    void run(section.id, () => restaurantApi.updateSection(section.id, body), t("saveFailed"));
  const toggleTable = (section: Section, tableId: string, on: boolean) =>
    change(section, { tableIds: on ? [...new Set([...section.tableIds, tableId])] : section.tableIds.filter((id) => id !== tableId) });

  const Shell = bare ? "div" : Card;
  const Body = bare ? "div" : CardContent;
  return (
    <Shell className={bare ? "space-y-3" : "gap-2"} data-sections-card={floor.id}>
      {bare ? (
        <h2 className="flex items-center gap-2 text-body font-semibold text-foreground" title={t("description")}>
          <MapPinned className="size-4 text-ink-3" aria-hidden />
          {t("title")}
        </h2>
      ) : (
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <MapPinned className="size-4" aria-hidden />
            {t("title")}
          </CardTitle>
          <CardDescription>{t("description")}</CardDescription>
        </CardHeader>
      )}
      <Body className="space-y-3">
        {sections.length === 0 ? <p className="text-small text-ink-3">{t("none")}</p> : null}
        {sections.map((section) => (
          <div key={section.id} className="space-y-2 rounded-xl border p-3" data-section={section.name}>
            <div className="flex flex-wrap items-center gap-2">
              {renaming?.id === section.id ? (
                <>
                  <Input value={renaming.name} onChange={(event) => setRenaming({ id: section.id, name: event.target.value })} className="h-8 w-48" maxLength={60} aria-label={t("name")} />
                  <Button type="button" size="sm" disabled={busy !== null || !renaming.name.trim()} onClick={() => { change(section, { name: renaming.name.trim() }); setRenaming(null); }}>
                    {t("save")}
                  </Button>
                </>
              ) : (
                <button type="button" className="font-medium hover:underline" onClick={() => setRenaming({ id: section.id, name: section.name })} data-section-rename={section.name}>
                  {section.name}
                </button>
              )}
              {section.isActive ? null : <Badge variant="secondary">{t("off")}</Badge>}
              <Button type="button" size="sm" variant="quiet" className="ms-auto" disabled={busy !== null} onClick={() => change(section, { isActive: !section.isActive })} data-section-switch={section.isActive ? "off" : "on"}>
                {busy === section.id ? <Loader2 className="size-4 animate-spin" /> : <Power className="size-4" />}
                {section.isActive ? t("switchOff") : t("switchOn")}
              </Button>
            </div>
            {section.isActive ? (
              <div className="flex flex-wrap gap-3" data-section-tables={section.name}>
                {tables.map((table) => (
                  <label key={table.id} className="flex items-center gap-1.5 text-small">
                    <Checkbox checked={section.tableIds.includes(table.id)} disabled={busy !== null} onCheckedChange={(on) => toggleTable(section, table.id, on === true)} data-section-table={table.name} />
                    {table.name}
                  </label>
                ))}
              </div>
            ) : null}
          </div>
        ))}
        <div className="space-y-1.5">
          <Label htmlFor={`section-new-${floor.id}`}>{t("newName")}</Label>
          <div className="flex gap-2">
            <Input id={`section-new-${floor.id}`} value={name} onChange={(event) => setName(event.target.value)} placeholder={t("newPlaceholder")} maxLength={60} className="h-9 min-w-0 flex-1" data-section-new="" />
            <Button type="button" size="sm" variant="secondary" disabled={busy !== null || !name.trim()} onClick={add} data-section-add="">
              {busy === "add" ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
              {t("add")}
            </Button>
          </div>
        </div>
      </Body>
    </Shell>
  );
}

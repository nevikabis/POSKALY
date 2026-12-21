"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { describeApiError } from "@/lib/api/client";
import { GRID_LIMITS } from "@/lib/restaurant/floor-layout";
import { restaurantApi } from "@/lib/restaurant/restaurant-client";
import type { RestaurantFloor } from "@/lib/restaurant/restaurant-view";

/**
 * RST5 (D-330): adding a floor (a room, the terrace) to the branch, or renaming one. A new floor goes last;
 * its tables are added on it afterwards.
 */
export function FloorDialog({
  open,
  onOpenChange,
  locationId,
  floor,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  locationId: string;
  /** The floor to rename; null to add one. */
  floor: RestaurantFloor | null;
  /** Hears the floor saved (a new one's id, to open it). */
  onSaved: (floorId: string) => void;
}) {
  const t = useTranslations("restaurant.floors.floor");
  const tc = useTranslations("common");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(floor?.name ?? "");
    setBusy(false);
    setProblem(null);
  }, [open, floor]);

  const trimmed = name.trim();
  const complete = trimmed.length > 0 && trimmed.length <= GRID_LIMITS.floorName && trimmed !== floor?.name;

  async function submit() {
    if (busy || !complete) return;
    setBusy(true);
    setProblem(null);
    try {
      const saved = floor
        ? await restaurantApi.updateFloor(floor.id, { name: trimmed })
        : await restaurantApi.createFloor({ locationId, name: trimmed });
      onOpenChange(false);
      onSaved(saved.id);
    } catch (error) {
      setBusy(false);
      setProblem(describeApiError(error, t("failed")));
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-sm" data-floor-dialog={floor ? "rename" : "add"}>
        <DialogHeader>
          <DialogTitle>{floor ? t("renameTitle") : t("addTitle")}</DialogTitle>
          <DialogDescription>{floor ? t("renameDescription") : t("addDescription")}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="floor-name" required>{t("name")}</Label>
            <Input id="floor-name" value={name} maxLength={GRID_LIMITS.floorName} placeholder={t("namePlaceholder")} onChange={(event) => setName(event.target.value)} disabled={busy} autoComplete="off" autoFocus />
          </div>
          {problem ? (
            <p role="alert" className="rounded-control border border-status-danger-line bg-status-danger-soft px-3 py-2 text-small text-status-danger-ink">
              {problem}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
              {tc("cancel")}
            </Button>
            <Button type="submit" disabled={busy || !complete}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              {floor ? tc("save") : t("add")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Sparkles } from "@/components/icons/i/sparkles";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { HOTEL_STARTERS_HIDDEN_KEY, missingHotelStarters } from "@/lib/access/hotel-starter-roles";
import { starterPermissionsFor, type RoleStarter } from "@/lib/access/role-starters";
import type { RoleRow } from "@/lib/access/roles";

/**
 * Posmic D-845: a hotel shop starts with the presets alone; its own roles (Reception, Hotel manager, Housekeeping, its
 * supervisor, the bar's cashier, the night auditor) were only in the "New role" dialog. This card offers the ones not added
 * yet, each with one click or all together, through the dialog's own write (POST /api/staff/roles: the starter's name and
 * description in the reader's language, only the keys the editor holds). "Not now" hides it in this browser.
 */
export function HotelStarterRolesCard({ roles, holds, onAdded }: { roles: readonly RoleRow[]; holds: (key: string) => boolean; onAdded: (role: RoleRow) => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [hidden, setHidden] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    try {
      setHidden(window.localStorage.getItem(HOTEL_STARTERS_HIDDEN_KEY) === "1");
    } catch {
      setHidden(false);
    }
  }, []);

  const nameOf = (starter: RoleStarter) => tSafe(`roles.starters.${starter.key}.name`, starter.name);
  const descriptionOf = (starter: RoleStarter) => tSafe(`roles.starters.${starter.key}.description`, starter.description);
  const missing = missingHotelStarters(
    roles.map((role) => role.name),
    nameOf,
  );
  if (hidden || missing.length === 0) return null;

  const add = async (starters: readonly RoleStarter[]) => {
    setBusy(starters.length === 1 ? starters[0]!.key : "all");
    let last: RoleRow | null = null;
    try {
      for (const starter of starters) {
        const { role } = await apiClient.post<{ role: RoleRow }>("/api/staff/roles", {
          name: nameOf(starter),
          description: descriptionOf(starter),
          permissions: starterPermissionsFor(starter, holds).granted,
        });
        last = role;
        toast.success(tSafe("roles.created", "{name} added", { name: role.name }));
      }
    } catch (error) {
      toast.error(describeApiError(error, tSafe("roles.saveFailed", "The role was not saved")));
    } finally {
      setBusy(null);
      if (last) onAdded(last);
    }
  };

  const hide = () => {
    setHidden(true);
    try {
      window.localStorage.setItem(HOTEL_STARTERS_HIDDEN_KEY, "1");
    } catch {
      // A browser that keeps nothing shows the card again next time.
    }
  };

  return (
    <div className="rounded-lg border border-primary/30 bg-primary/5 p-4" data-testid="hotel-starter-roles">
      <div className="flex flex-wrap items-start gap-3">
        <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{tSafe("roles.hotelStarters.title", "Roles a hotel needs")}</p>
          <p className="text-xs text-muted-foreground">
            {tSafe(
              "roles.hotelStarters.description",
              "Add the hotel's own roles in one click: each gets the permissions its work needs, and you can change them after adding it.",
            )}
          </p>
        </div>
        <div className="flex gap-2">
          <Button type="button" size="sm" disabled={busy !== null} onClick={() => void add(missing)}>
            {busy === "all" ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {tSafe("roles.hotelStarters.addAll", "Add all")}
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={hide}>
            {tSafe("roles.hotelStarters.notNow", "Not now")}
          </Button>
        </div>
      </div>
      <ul className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {missing.map((starter) => (
          <li key={starter.key} className="flex items-start gap-2 rounded-md border bg-background p-2.5" data-testid={`hotel-starter-${starter.key}`}>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{nameOf(starter)}</p>
              <p className="text-xs text-muted-foreground">{descriptionOf(starter)}</p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="shrink-0 gap-1"
              disabled={busy !== null}
              onClick={() => void add([starter])}
              aria-label={tSafe("roles.hotelStarters.addOne", "Add {name}", { name: nameOf(starter) })}
            >
              {busy === starter.key ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              {tSafe("roles.hotelStarters.add", "Add")}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

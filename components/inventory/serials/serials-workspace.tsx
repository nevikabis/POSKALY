"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Search } from "@/components/icons/i/search";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { AdminFormStickyHeader } from "@/components/common/admin-form-sticky-header";
import { InventoryItemPicker, type PickedItem } from "@/components/inventory/inventory-item-picker";
import { FlaggedSerials } from "@/components/inventory/serials/flagged-serials";
import { SerialEntryField } from "@/components/inventory/serials/serial-entry-field";
import { SerialHistoryPanel } from "@/components/inventory/serials/serial-history-panel";
import { useSerialItems } from "@/components/inventory/serials/use-serial-items";
import { apiClient, describeApiError } from "@/lib/api/client";
import { serialEntriesPayload } from "@/lib/inventory/serial-entry";
import type { SerialEntry } from "@/lib/inventory/serial-rules";

/**
 * Inventory → Serial numbers (X2-B): the IMEI search with each unit's
 * history (P37), the flagged units an offline sale named (P36), and the
 * serials of units a branch held before Track serials was turned on.
 */
export function SerialsWorkspace({
  initialQuery,
  canAdjust,
  locations,
}: {
  initialQuery: string;
  canAdjust: boolean;
  locations: Array<{ _id: string; name: string; isDefault: boolean }>;
}) {
  const t = useTranslations("inventory.serials");
  const [query, setQuery] = useState(initialQuery);

  return (
    <div className="space-y-4" data-testid="serials-workspace">
      <AdminFormStickyHeader title={t("page.title")} description={t("page.description")} />
      <Card>
        <CardContent className="space-y-4 pt-6">
          <div className="relative max-w-xl">
            <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              autoFocus
              value={query}
              autoComplete="off"
              className="ps-9 font-mono"
              placeholder={t("page.searchPlaceholder")}
              aria-label={t("page.searchPlaceholder")}
              onChange={(event) => setQuery(event.target.value)}
              data-testid="serial-search-input"
            />
          </div>
          <SerialHistoryPanel query={query} showEmpty />
        </CardContent>
      </Card>
      {canAdjust ? <FlaggedSerials canClear /> : null}
      {canAdjust && locations.length > 0 ? <RegisterSerials locations={locations} /> : null}
    </div>
  );
}

/** Units a branch held before Track serials was on get their numbers; no stock moves. */
function RegisterSerials({ locations }: { locations: Array<{ _id: string; name: string; isDefault: boolean }> }) {
  const t = useTranslations("inventory.serials");
  const [locationId, setLocationId] = useState((locations.find((location) => location.isDefault) ?? locations[0])!._id);
  const [item, setItem] = useState<PickedItem | null>(null);
  const [entries, setEntries] = useState<SerialEntry[]>([]);
  const [saving, setSaving] = useState(false);
  const tracked = useSerialItems(item ? [item.productId] : []);
  const room = item ? Math.max(0, Math.floor(item.available)) : 0;

  const submit = async () => {
    if (!item || entries.length === 0) return;
    setSaving(true);
    try {
      const { registered } = await apiClient.post<{ registered: number }>(
        "/api/serials",
        { productId: item.productId, variantId: item.variantId, locationId, serials: serialEntriesPayload(entries) },
        { headers: { "Idempotency-Key": `serial-register-${crypto.randomUUID()}` } },
      );
      toast.success(t("register.done", { count: registered }));
      setEntries([]);
      setItem(null);
    } catch (error) {
      toast.error(describeApiError(error, t("register.failed")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card data-testid="register-serials">
      <CardHeader>
        <CardTitle>{t("register.title")}</CardTitle>
        <CardDescription>{t("register.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="max-w-xs space-y-1.5">
          <Label htmlFor="register-branch">{t("history.branch")}</Label>
          <NativeSelect
            id="register-branch"
            value={locationId}
            disabled={saving}
            onChange={(event) => {
              setLocationId(event.target.value);
              setItem(null);
              setEntries([]);
            }}
          >
            {locations.map((location) => (
              <option key={location._id} value={location._id}>
                {location.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        {item ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium">{item.variantName ? `${item.productName} / ${item.variantName}` : item.productName}</p>
              <Button type="button" variant="ghost" size="sm" disabled={saving}
                onClick={() => {
                  setItem(null);
                  setEntries([]);
                }}
              >
                {t("register.change")}
              </Button>
            </div>
            {tracked.has(item.productId) ? (
              <SerialEntryField idPrefix="register" name={item.productName} entries={entries} quantity={room} disabled={saving} onChange={setEntries} />
            ) : (
              <p className="text-sm text-muted-foreground">{t("register.notTracked")}</p>
            )}
            <Button type="button" disabled={saving || entries.length === 0 || !tracked.has(item.productId)} onClick={() => void submit()}>
              {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
              {t("register.submit", { count: entries.length })}
            </Button>
          </div>
        ) : (
          <InventoryItemPicker locationId={locationId} taken={new Set()} placeholder={t("register.pick")} onPick={setItem} />
        )}
      </CardContent>
    </Card>
  );
}

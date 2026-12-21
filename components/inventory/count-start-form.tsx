"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { ClipboardList } from "@/components/icons/i/clipboard-list";
import { ScanLine } from "@/components/icons/i/scan-line";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { FormActionBar } from "@/components/common/action-bar";
import { FormLayout, FormSection } from "@/components/common/form-layout";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { OptionCard, OptionCardGroup } from "@/components/common/option-card";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { mayHaveSaved, useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { StockCountScope } from "@/lib/inventory/count-rules";

/**
 * Inventory → Stock counts → Start: which branch, and whether the sheet holds
 * every item the branch stocks (a full count) or starts empty and is filled as
 * items are scanned (a partial count, an aisle or a shelf).
 */
export function CountStartForm({ locations, defaultLocationId }: { locations: Array<{ _id: string; name: string }>; defaultLocationId: string }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const [locationId, setLocationId] = useState(defaultLocationId);
  const [scope, setScope] = useState<StockCountScope>("full");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const startKey = useRequestKey("count");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const { count } = await apiClient.post<{ count: { id: string } }>(
        "/api/inventory/counts",
        { locationId, scope, note: note.trim() || undefined },
        { headers: { "Idempotency-Key": startKey.current() } },
      );
      startKey.settle();
      router.push(`/inventory/counts/${count.id}`);
    } catch (error) {
      toast.error(
        mayHaveSaved(error)
          ? tSafe("inventory.maybeSaved", "An earlier try may have gone through. Check the list before saving again.")
          : describeApiError(error, tSafe("inventory.counts.startFailed", "The count was not started")),
      );
      // A start whose answer was lost keeps its key: Start again opens that count, not a second sheet.
      startKey.settle(error);
      setSaving(false);
    }
  };

  return (
    <PageShell width="form">
      <PageHeader title={tSafe("inventory.counts.startTitle", "Start a stock count")} />
      <form onSubmit={(event) => void submit(event)} data-testid="count-start-form">
        <FormLayout
          actionBar={
            <FormActionBar
              mode="create"
              saving={saving}
              canSave={Boolean(locationId)}
              reason={tSafe("inventory.counts.branchToContinue", "Choose a branch to continue")}
              saveLabel={tSafe("inventory.counts.start", "Start a count")}
              cancelLabel={t("common.cancel")}
              onCancel={() => router.push("/inventory/counts")}
            />
          }
        >
          <FormSection title={tSafe("inventory.adjustments.detailsTitle", "Details")}>
          <div className="space-y-2 sm:max-w-sm">
            <Label htmlFor="count-location">{tSafe("inventory.list.branch", "Branch")}</Label>
            <NativeSelect id="count-location" value={locationId} onChange={(event) => setLocationId(event.target.value)} disabled={saving}>
              {locations.map((location) => (
                <option key={location._id} value={location._id}>
                  {location.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <OptionCardGroup value={scope} onValueChange={(value) => setScope(value as StockCountScope)} disabled={saving} className="sm:grid-cols-2" aria-label={tSafe("inventory.counts.scopeFull", "Full count")}>
            <OptionCard
              value="full"
              icon={<ClipboardList />}
              title={tSafe("inventory.counts.scopeFull", "Full count")}
              description={tSafe("inventory.counts.scopeFullHint", "Every item this branch holds is on the sheet, with what the system expects.")}
            />
            <OptionCard
              value="partial"
              icon={<ScanLine />}
              title={tSafe("inventory.counts.scopePartial", "Partial count")}
              description={tSafe("inventory.counts.scopePartialHint", "The sheet starts empty: scan or add the items of an aisle or a shelf.")}
            />
          </OptionCardGroup>
          <div className="space-y-2">
            <Label htmlFor="count-note">{tSafe("inventory.adjustments.note", "Note")}</Label>
            <Textarea id="count-note" value={note} maxLength={1000} rows={2} onChange={(event) => setNote(event.target.value)} disabled={saving} />
          </div>
          </FormSection>
        </FormLayout>
      </form>
    </PageShell>
  );
}

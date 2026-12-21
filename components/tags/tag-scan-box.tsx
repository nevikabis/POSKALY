"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { scanSummary, type TagResolution } from "@/lib/tags/tags-view";

/**
 * BT Wave 1 Lane S (D-778): the scan box: a scanner (it types the code and Enter) or a typed code, resolved to its tag and what
 * it stands for (GET /api/tags/resolve). Used by Inventory → Tags; the till and Wave 2's screens (a gym's check-in, a
 * laundry's garment, a hotel's key) drop it in and act on `onResolved`. `locationId` writes the scan to the tag's history.
 */
export function TagScanBox({ locationId, onResolved, autoFocus = false }: { locationId?: string | null; onResolved?: (result: TagResolution) => void; autoFocus?: boolean }) {
  const t = useFallbackTranslator(useTranslations());
  const [code, setCode] = useState("");
  const [result, setResult] = useState<TagResolution | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const resolve = async () => {
    const value = code.trim();
    if (!value) return;
    setBusy(true);
    setError(null);
    try {
      const answer = (await native(api.GET("/api/tags/resolve", { params: { query: { code: value, ...(locationId ? { locationId } : {}) } } }))) as TagResolution;
      setResult(answer);
      onResolved?.(answer);
      setCode("");
    } catch (failure) {
      setError(describeApiError(failure, t("btgs.tags.scanFailed", "The code could not be looked up")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2" data-testid="tag-scan-box">
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void resolve();
        }}
      >
        <Input autoFocus={autoFocus} aria-label={t("btgs.tags.scan", "Scan or type a code")} placeholder={t("btgs.tags.scan", "Scan or type a code")} value={code} onChange={(event) => setCode(event.target.value)} />
        <Button type="submit" disabled={busy || !code.trim()}>
          {t("btgs.tags.find", "Find")}
        </Button>
      </form>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {result ? (
        <p className={`text-sm ${result.found && result.active ? "text-ink" : "text-status-warning-ink"}`} data-testid="tag-scan-result">
          <b>{result.code}</b>{" "}
          {scanSummary(result, {
            notFound: t("btgs.tags.notFound", "No tag has this code"),
            active: t("btgs.tags.statuses.active", "Active"),
            ended: (status) => t(`btgs.tags.statuses.${status}`, status),
            replacedBy: (next) => t("btgs.tags.replacedBy", "replaced by {code}", { code: next }),
          })}
          {result.subject?.detail ? ` · ${result.subject.detail}` : ""}
        </p>
      ) : null}
    </div>
  );
}

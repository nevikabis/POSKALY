"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { TagLabelSheet } from "@/components/tags/tag-label-sheet";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { lPost, type TagLabelsAnswer } from "@/lib/laundry/laundry-api";

/**
 * BT L2 Laundry (D-783): print (or reprint: the same button) a job's garment tags, or the ones named. The server queues one
 * `label` job at the branch's label printer and answers the labels, which are drawn here as well (barcode and QR) so the
 * browser prints them when no printer device is paired. Garments still untagged are tagged first.
 */
export function GarmentLabels({ jobId, garmentIds, locationId }: { jobId?: string | null; garmentIds?: string[]; locationId?: string | null }) {
  const t = useTranslations("laundry.tags");
  const [answer, setAnswer] = useState<TagLabelsAnswer | null>(null);
  const [busy, setBusy] = useState(false);

  const print = async () => {
    setBusy(true);
    try {
      const printed = await lPost<TagLabelsAnswer>("/garments/labels", { ...(jobId ? { jobId } : {}), ...(garmentIds && garmentIds.length > 0 ? { garmentIds } : {}), locationId: locationId ?? null, format: "both" });
      setAnswer(printed);
      toast.success(printed.printJobId ? t("sentToPrinter", { count: printed.labels.length }) : t("ready", { count: printed.labels.length }));
    } catch (error) {
      toast.error(describeApiError(error, t("printFailed")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2" data-testid="laundry-garment-labels">
      <div className="flex flex-wrap gap-2 print:hidden">
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void print()}>
          {answer ? t("reprint") : t("print")}
        </Button>
        {answer ? (
          <>
            <Button size="sm" variant="ghost" onClick={() => window.print()}>{t("printHere")}</Button>
            <Button size="sm" variant="ghost" onClick={() => setAnswer(null)}>{t("close")}</Button>
          </>
        ) : null}
      </div>
      {answer ? <TagLabelSheet labels={answer.labels} /> : null}
    </div>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Check } from "@/components/icons/i/check";
import { Star } from "@/components/icons/filled/star";
import Link from "@/components/language/link";
import { FormSection } from "@/components/common/form-layout";
import { StatStrip, StatStripCell, StatStripSkeleton } from "@/components/common/stat-strip";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { LOW_RATING, type CustomerFeedbackSummary, type FeedbackRow } from "@/lib/customers/feedback-values";
import { cn } from "@/lib/utils";

/** A rating as five stars, the given number filled. */
export function RatingStars({ rating, className }: { rating: number; className?: string }) {
  return (
    <span className={cn("inline-flex", className)} aria-hidden>
      {[1, 2, 3, 4, 5].map((value) => (
        <Star key={value} filled={value <= rating} className={cn("h-3.5 w-3.5", value <= rating ? "text-status-warning" : "text-muted-foreground/40")} />
      ))}
    </span>
  );
}

/**
 * The customer's Feedback card (CRM 2 P47): what they answered after their
 * sales at the viewer's branches, the average and the low ones; someone who
 * may edit customers marks an answer as seen to.
 */
export function CustomerFeedbackCard({ customerId, canEdit }: { customerId: string; canEdit: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const [summary, setSummary] = useState<CustomerFeedbackSummary | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setSummary(await apiClient.get<CustomerFeedbackSummary>(`/api/customers/${customerId}/feedback`));
    } catch {
      setSummary({ count: 0, average: null, low: 0, rows: [] });
    }
  }, [customerId]);

  useEffect(() => {
    void load();
  }, [load]);

  const setHandled = async (row: FeedbackRow, handled: boolean) => {
    setSaving(row.id);
    try {
      const after = await apiClient.patch<FeedbackRow>(
        `/api/customer-feedback/${row.id}`,
        { handled },
        { headers: { "Idempotency-Key": `feedback-${row.id}-${crypto.randomUUID()}` } },
      );
      setSummary((current) => (current ? { ...current, rows: current.rows.map((item) => (item.id === row.id ? after : item)) } : current));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("customers.feedback.saveFailed", "That was not saved")));
    } finally {
      setSaving(null);
    }
  };

  return (
    <div data-testid="customer-feedback-card">
    <FormSection title={tSafe("customers.feedback.title", "Feedback")} description={tSafe("customers.feedback.description", "What they said when asked after a sale.")} fullWidth>
      <div className="space-y-3">
        {summary === null ? (
          <StatStripSkeleton items={3} />
        ) : summary.count === 0 ? (
          <p className="text-muted-foreground text-sm">{tSafe("customers.feedback.empty", "No feedback yet.")}</p>
        ) : (
          <>
            <StatStrip>
              <StatStripCell label={tSafe("customers.feedback.answers", "Answers")} value={format.number(summary.count)} />
              <StatStripCell
                label={tSafe("customers.feedback.average", "Average")}
                value={summary.average === null ? "—" : tSafe("customers.feedback.outOfFive", "{rating} / 5", { rating: format.number(summary.average) })}
                strong
              />
              <StatStripCell label={tSafe("customers.feedback.low", "2 or less")} value={format.number(summary.low)} tone={summary.low > 0 ? "rose" : undefined} />
            </StatStrip>
            <ul className="divide-y divide-border border-y border-border">
              {summary.rows.map((row) => (
                <li key={row.id} className="space-y-1 p-3 text-sm" data-testid="customer-feedback-row">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <RatingStars rating={row.rating} />
                      <span className="sr-only">{tSafe("customers.feedback.outOfFive", "{rating} / 5", { rating: row.rating })}</span>
                      <Link href={`/sales/${row.saleId}`} className="font-mono text-xs hover:underline">
                        {row.saleNumber}
                      </Link>
                    </div>
                    <span className="text-muted-foreground text-xs">{format.dateTime(new Date(row.at), { dateStyle: "medium" })}</span>
                  </div>
                  {row.comment ? <p className="whitespace-pre-wrap">{row.comment}</p> : null}
                  <div className="text-muted-foreground flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span>{[row.locationName, row.cashierName].filter(Boolean).join(" · ")}</span>
                    {row.handledAt ? (
                      <span className="inline-flex items-center gap-1 text-status-success-ink">
                        <Check className="h-3.5 w-3.5" aria-hidden />
                        {tSafe("customers.feedback.handledBy", "Seen to by {name}", { name: row.handledByName ?? "—" })}
                        {canEdit ? (
                          <Button type="button" variant="link" className="ms-1 text-ink-3 underline" disabled={saving === row.id} onClick={() => void setHandled(row, false)}>
                            {tSafe("customers.feedback.undo", "Undo")}
                          </Button>
                        ) : null}
                      </span>
                    ) : canEdit && row.rating <= LOW_RATING ? (
                      <Button size="sm" variant="secondary" className="h-7" disabled={saving === row.id} onClick={() => void setHandled(row, true)}>
                        {tSafe("customers.feedback.markHandled", "Mark as seen to")}
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </FormSection>
    </div>
  );
}

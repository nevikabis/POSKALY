"use client";

import { useFormatter, useTranslations } from "next-intl";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { RatingStars } from "@/components/customers/feedback/customer-feedback-card";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { FeedbackRow } from "@/lib/customers/feedback-values";

/** What the customer said about this sale when asked the next day (CRM 2 P47); nothing when they have not. */
export function SaleFeedbackCard({ feedback }: { feedback: FeedbackRow | null }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  if (!feedback) return null;
  return (
    <Card data-testid="sale-feedback">
      <CardHeader>
        <CardTitle className="text-base">{tSafe("customers.feedback.saleTitle", "Customer's feedback")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-1 text-sm">
        <div className="flex items-center gap-2">
          <RatingStars rating={feedback.rating} />
          <span className="font-medium">{tSafe("customers.feedback.outOfFive", "{rating} / 5", { rating: feedback.rating })}</span>
        </div>
        {feedback.comment ? <p className="whitespace-pre-wrap">{feedback.comment}</p> : null}
        <p className="text-muted-foreground text-xs">
          {format.dateTime(new Date(feedback.at), { dateStyle: "medium", timeStyle: "short" })}
          {feedback.handledAt ? ` · ${tSafe("customers.feedback.handledBy", "Seen to by {name}", { name: feedback.handledByName ?? "—" })}` : ""}
        </p>
      </CardContent>
    </Card>
  );
}

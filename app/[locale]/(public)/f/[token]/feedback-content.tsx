"use client";

import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Star } from "@/components/icons/i/star";
import { PublicDocumentCard, PublicStateCard } from "@/components/patterns/public-page";
import { PublicShopPage } from "@/components/port/public-shop-page";
import { Button, PlainButton } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { FEEDBACK_COMMENT_MAX, LOW_RATING, type FeedbackPage } from "@/lib/customers/feedback-values";
import { cn } from "@/lib/utils";
import { useAppSettings } from "@/providers/app-settings-provider";

/**
 * The feedback page (CRM 2 P46): 1 to 5, an optional comment, once a sale;
 * then thanks, and "Don't ask me again" (or "Ask me again") whatever they did.
 */
export function FeedbackContent({ token, initial, busy: limited = false }: { token: string; initial: FeedbackPage; busy?: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const { storeName } = useAppSettings();
  const business = storeName || tSafe("feedback.page.theBusiness", "the business");
  const [page, setPage] = useState<FeedbackPage>(initial);
  const [rating, setRating] = useState<number | null>(null);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"failed" | "closed" | null>(null);
  const base = `/api/feedback/${encodeURIComponent(token)}`;

  const post = async (path: string, body: unknown) => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const answer = (await response.json().catch(() => null)) as { data?: FeedbackPage; error?: { code?: string } } | null;
      if (response.status === 409) {
        setError("closed");
        return;
      }
      if (!response.ok || !answer?.data) throw new Error("refused");
      setPage(answer.data);
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  };

  if (!page.valid) {
    return (
      <PublicShopPage>
        <PublicStateCard
          kind={limited ? "closed" : "not_found"}
          title={limited ? tSafe("feedback.page.busyTitle", "Please wait a moment") : tSafe("feedback.page.invalidTitle", "This link does not work")}
          body={
            limited
              ? tSafe("feedback.page.busyText", "This page was opened too many times from here. Try again in a few minutes.")
              : tSafe("feedback.page.invalidText", "It may be out of date. Thank you for shopping at {business}.", { business })
          }
        />
      </PublicShopPage>
    );
  }

  const optOut = (
    <div className="border-t border-border pt-3 text-center text-small">
      {page.optedOut ? (
        <p className="text-ink-2">
          {tSafe("feedback.page.optedOut", "We will not ask you again.")}{" "}
          <PlainButton type="button" className="text-action-ink underline-offset-4 hover:underline" disabled={busy} onClick={() => void post(`${base}/opt-out`, { optOut: false })}>
            {tSafe("feedback.page.askAgain", "Ask me again")}
          </PlainButton>
        </p>
      ) : (
        <PlainButton type="button" className="text-ink-2 underline-offset-4 hover:underline" disabled={busy} onClick={() => void post(`${base}/opt-out`, { optOut: true })} data-testid="feedback-opt-out">
          {tSafe("feedback.page.dontAsk", "Don't ask me again")}
        </PlainButton>
      )}
    </div>
  );

  const sale = tSafe("feedback.page.sale", "Your purchase {number} on {date}", {
    number: page.saleNumber,
    date: format.dateTime(new Date(page.soldAt), { dateStyle: "medium" }),
  });

  if (page.given) {
    const low = page.given.rating <= LOW_RATING;
    return (
      <PublicShopPage>
        <div className="flex flex-col gap-4" data-testid="feedback-thanks">
          <PublicStateCard
            kind="done"
            title={tSafe("feedback.page.thanksTitle", "Thank you!")}
            body={
              low
                ? tSafe("feedback.page.thanksLow", "We are sorry it was not better. Someone from {business} will be in touch.", { business })
                : tSafe("feedback.page.thanksText", "You rated it {rating} out of 5. It helps {business} do better.", { rating: page.given.rating, business })
            }
          />
          {optOut}
        </div>
      </PublicShopPage>
    );
  }

  if (!page.open || error === "closed") {
    return (
      <PublicShopPage>
        <PublicStateCard
          kind="closed"
          title={tSafe("feedback.page.closedTitle", "Thank you")}
          body={tSafe("feedback.page.closedText", "{business} is not taking feedback right now.", { business })}
        />
      </PublicShopPage>
    );
  }

  return (
    <PublicShopPage>
      <PublicDocumentCard title={tSafe("feedback.page.title", "How was it at {business}?", { business })} meta={sale}>
        <div className="flex justify-center gap-1" role="radiogroup" aria-label={tSafe("feedback.page.ratingLabel", "Your rating, from 1 to 5")}>
          {[1, 2, 3, 4, 5].map((value) => (
            <PlainButton
              key={value}
              type="button"
              role="radio"
              aria-checked={rating === value}
              aria-label={tSafe("feedback.page.ratingValue", "{rating} out of 5", { rating: value })}
              onClick={() => setRating(value)}
              className="rounded-lg p-1 outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft"
              data-testid={`feedback-rating-${value}`}
            >
              <Star className={cn("size-9", rating !== null && value <= rating ? "fill-status-warning text-status-warning" : "text-ink-3")} aria-hidden />
            </PlainButton>
          ))}
        </div>
        <div className="flex flex-col gap-1">
          <Textarea
            value={comment}
            maxLength={FEEDBACK_COMMENT_MAX}
            rows={3}
            placeholder={tSafe("feedback.page.commentPlaceholder", "Anything you want to tell us? (optional)")}
            aria-label={tSafe("feedback.page.commentLabel", "Your comment")}
            onChange={(event) => setComment(event.target.value)}
          />
          <p className="text-end text-caption tabular-nums text-ink-3">
            {comment.length}/{FEEDBACK_COMMENT_MAX}
          </p>
        </div>
        {error === "failed" ? (
          <p className="text-center text-small text-status-danger-ink" role="alert">
            {tSafe("feedback.page.failed", "That did not go through. Please try again in a moment.")}
          </p>
        ) : null}
        <Button className="w-full" disabled={rating === null || busy} onClick={() => void post(base, { rating, comment: comment.trim() || null })} data-testid="feedback-send">
          {busy ? <Loader2 className="me-2 size-4 animate-spin" aria-hidden /> : null}
          {tSafe("feedback.page.send", "Send")}
        </Button>
        {optOut}
      </PublicDocumentCard>
    </PublicShopPage>
  );
}

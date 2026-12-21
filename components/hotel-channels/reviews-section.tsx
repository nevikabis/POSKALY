"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar } from "@/components/common/filters-bar";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { ClipboardCheck } from "@/components/icons/i/clipboard-check";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { hGet, hPost, num } from "@/lib/hotel/hotel-api";
import { cn } from "@/lib/utils";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import type { ChannelReview } from "./channel-view";

/**
 * BT Wave 3 Lane H4 (D-788): channel bookings that did not fit (no room left, a code not mapped, rooms changed at the channel,
 * a guest in the house cancelled there), newest first, with the reason: try again (after freeing a room or mapping the code),
 * link a booking made by hand (its id), or dismiss with a note.
 */
export function ReviewsSection() {
  const t = useFallbackTranslator(useTranslations());
  const money = useCurrencyFormatter();
  const [status, setStatus] = useState<ChannelReview["status"]>("open");
  const [reviews, setReviews] = useState<ChannelReview[]>([]);
  const [acting, setActing] = useState<{ review: ChannelReview; kind: "link" | "dismiss"; value: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setReviews((await hGet<{ reviews: ChannelReview[] }>("/channel-reviews", { status })).reviews);
    } catch (error) {
      toast.error(describeApiError(error, t("hotelChannels.loadFailed", "It could not be loaded")));
    }
  }, [status, t]);
  useEffect(() => void load(), [load]);

  const run = async (work: () => Promise<unknown>) => {
    try {
      await work();
      setActing(null);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("hotelChannels.saveFailed", "It could not be saved")));
      await load();
    }
  };

  const actionLabel = (action: ChannelReview["action"]) => ({ new: t("hotelChannels.reviews.new", "New"), modify: t("hotelChannels.reviews.modify", "Changed"), cancel: t("hotelChannels.reviews.cancel", "Cancelled") })[action];

  const columns: RecordColumn[] = [
    { key: "booking", head: t("hotelChannels.reviews.heads.booking", "Channel booking"), width: "minmax(0,1.2fr)" },
    { key: "reason", head: t("hotelChannels.reviews.heads.reason", "Why it needs a look"), width: "minmax(0,1fr)" },
    { key: "action", width: "8rem" },
    { key: "actions", width: "20rem" },
  ];

  return (
    <div className="space-y-4">
      <FiltersBar>
        <NativeSelect aria-label={t("hotelChannels.status", "Status")} value={status} onChange={(event) => setStatus(event.target.value as ChannelReview["status"])}>
          <option value="open">{t("hotelChannels.reviews.open", "To review")}</option>
          <option value="resolved">{t("hotelChannels.reviews.resolved", "Resolved")}</option>
          <option value="dismissed">{t("hotelChannels.reviews.dismissed", "Dismissed")}</option>
        </NativeSelect>
      </FiltersBar>
      {reviews.length === 0 ? (
        <EmptyState kind="empty" icon={<ClipboardCheck />} title={t("hotelChannels.reviews.empty", "Nothing to review")} description={t("hotelChannels.reviews.emptyText", "Bookings from a channel that did not fit are listed here, with the reason.")} />
      ) : (
        <RecordList columns={columns}>
          <RecordRows>
            {reviews.map((review) => {
              const guest = `${review.message.guest} · ${review.message.arrival} → ${review.message.departure} · ${review.message.rooms} · ${money(num(review.message.total))}`;
              return (
                <li key={review.id} data-testid="channel-review">
                  <div className={cn(RECORD_ROW, "hover:bg-card")}>
                    <RecordLead>
                      <span className="block truncate text-body font-semibold text-ink">{review.channelName} · {review.externalId}</span>
                      <span className="block truncate text-caption font-normal text-ink-3">{guest}</span>
                      <RecordFold className="text-caption">{review.reason}{review.reservationNumber ? ` · ${t("hotelChannels.reviews.booking", "Booking {number}", { number: review.reservationNumber })}` : ""}</RecordFold>
                    </RecordLead>
                    <RecordCell className="text-ink-2">
                      {review.reason}
                      {review.reservationNumber ? <span className="block text-caption text-ink-3">{t("hotelChannels.reviews.booking", "Booking {number}", { number: review.reservationNumber })}</span> : null}
                    </RecordCell>
                    <RecordCell><Badge variant="secondary">{actionLabel(review.action)}</Badge></RecordCell>
                    <RecordEnd>
                      {review.status === "open" ? (
                        <span className="flex flex-wrap justify-end gap-1">
                          <Button onClick={() => void run(() => hPost(`/channel-reviews/${review.id}/retry`, {}))}>{t("hotelChannels.reviews.retry", "Try again")}</Button>
                          <Button variant="secondary" onClick={() => setActing({ review, kind: "link", value: "" })}>{t("hotelChannels.reviews.link", "Link a booking")}</Button>
                          <Button variant="ghost" onClick={() => setActing({ review, kind: "dismiss", value: "" })}>{t("hotelChannels.reviews.dismiss", "Dismiss")}</Button>
                        </span>
                      ) : null}
                    </RecordEnd>
                  </div>
                </li>
              );
            })}
          </RecordRows>
        </RecordList>
      )}
      {acting ? (
        <FormDialog
          size="sm"
          title={acting.kind === "link" ? t("hotelChannels.reviews.link", "Link a booking") : t("hotelChannels.reviews.dismiss", "Dismiss")}
          description={`${acting.review.channelName} · ${acting.review.externalId}`}
          onClose={() => setActing(null)}
          foot={
            <>
              <Button variant="secondary" onClick={() => setActing(null)}>{t("hotelChannels.cancel", "Cancel")}</Button>
              <Button
                disabled={!acting.value.trim()}
                onClick={() => void run(() => (acting.kind === "link" ? hPost(`/channel-reviews/${acting.review.id}/link`, { reservationId: acting.value.trim() }) : hPost(`/channel-reviews/${acting.review.id}/dismiss`, { note: acting.value.trim() })))}
              >
                {t("hotelChannels.save", "Save")}
              </Button>
            </>
          }
        >
          <FormSection>
            <FormField id="channel-review-value" label={acting.kind === "link" ? t("hotelChannels.reviews.bookingId", "The booking's id") : t("hotelChannels.reviews.note", "Why it is dismissed")}>
              <Input id="channel-review-value" value={acting.value} onChange={(event) => setActing({ ...acting, value: event.target.value })} />
            </FormField>
          </FormSection>
        </FormDialog>
      ) : null}
    </div>
  );
}

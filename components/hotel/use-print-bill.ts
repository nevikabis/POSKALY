"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { hGet } from "@/lib/hotel/hotel-api";
import { printSlip } from "./booking-slip";
import { guestBillHtml, kindWord, type GuestBillData, type GuestBillWords } from "./guest-bill-print";

const WORDS = ["title", "draft", "bill", "receipt", "guest", "room", "stay", "booking", "phone", "what", "quantity", "amount", "discount", "taxIncluded", "taxAdded", "total", "roomCharges", "payments", "deposit", "payment", "refund", "toPay", "toGiveBack", "paid", "printed", "signature", "thanks"] as const satisfies ReadonlyArray<keyof GuestBillWords>;

/**
 * Posmic D-824, POS-170, POS-181 (`use-print-bill.ts`): the guest's bill printed as its own page (the bill so far, or the final
 * one), not the dialog. Posify has no `useHotelDates`: an instant reads in the browser's clock, the stay as its two days.
 */
export function usePrintBill(): { printing: boolean; print: (folioId: string) => Promise<void> } {
  const t = useTranslations("hotel.folio.guestBill");
  const tf = useTranslations("hotel.folio");
  const locale = useLocale();
  const [printing, setPrinting] = useState(false);
  const at = (instant: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(instant));
  const print = async (folioId: string) => {
    setPrinting(true);
    try {
      const bill = await hGet<GuestBillData>(`/folios/${folioId}/guest-bill`);
      const words = Object.fromEntries(WORDS.map((key) => [key, t(key)])) as GuestBillWords;
      const html = guestBillHtml(bill, words, { stay: bill.stay ? `${bill.stay.arrival} → ${bill.stay.departure}` : "", at, method: (method) => (tf.has(`tenders.${method}`) ? tf(`tenders.${method}`) : kindWord(method)) });
      if (!printSlip(html)) toast.error(tf("printBlocked"));
    } catch (error) {
      toast.error(describeApiError(error, tf("printFailed")));
    } finally {
      setPrinting(false);
    }
  };
  return { printing, print };
}

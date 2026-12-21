"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/**
 * The till's customer chip, after the phone (CRM 2 P33): " · Points expire
 * 5 May 2027", so the cashier can tell the customer to use them. Only while
 * Settings → Loyalty expires points and the customer holds some
 * (`POSCustomer.pointsExpireAt`).
 */
export function PointsExpiryNote({ at }: { at: string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  return (
    <span data-testid="pos-customer-points-expiry">
      {" · "}
      {tSafe("pos.customer.pointsExpiry", "Points expire {date}", { date: format.dateTime(new Date(at), { dateStyle: "medium" }) })}
    </span>
  );
}

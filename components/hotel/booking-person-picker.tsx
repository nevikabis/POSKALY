"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { hGet } from "@/lib/hotel/hotel-api";
import type { BookingCustomerHit, BookingGuestHit, BookingPeople } from "@/lib/hotel/hotel-booking-api";

/**
 * HC lane C (D-812, HC-10): who the booking is for, searched by name, phone or ID in the guest register and among the
 * customers at once. A guest shows their stays, nights, last stay and VIP; picking one fills the booker and makes them the
 * first room's primary staying guest. A customer picked is the booker only.
 */

export type PickedPerson = { kind: "guest"; hit: BookingGuestHit } | { kind: "customer"; customer: BookingCustomerHit };

export function BookingPersonPicker({ value, onChange }: { value: PickedPerson | null; onChange: (value: PickedPerson | null) => void }) {
  const t = useTranslations("hotel.bookingSearch");
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<BookingPeople>({ guests: [], customers: [] });

  useEffect(() => {
    if (q.trim().length < 2) {
      setHits({ guests: [], customers: [] });
      return;
    }
    const timer = setTimeout(() => {
      hGet<BookingPeople>("/booking/people", { q: q.trim() })
        .then(setHits)
        .catch(() => setHits({ guests: [], customers: [] }));
    }, 250);
    return () => clearTimeout(timer);
  }, [q]);

  if (value) {
    const guest = value.kind === "guest" ? value.hit : null;
    return (
      <div className="space-y-1 rounded-field border border-border px-3 py-2" data-testid="hotel-booking-person">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{guest ? guest.guest.fullName : value.kind === "customer" ? value.customer.name : ""}</span>
            {guest?.guest.vip ? <Badge variant="violet">{t("vip")}</Badge> : null}
            <Badge variant="neutral">{guest ? t("guest") : t("customer")}</Badge>
          </span>
          <Button size="sm" variant="ghost" onClick={() => onChange(null)}>{t("change")}</Button>
        </div>
        {guest ? (
          <p className="text-ink-3">
            {guest.guest.phone ? `${guest.guest.phone} · ` : ""}
            {guest.stays ? t("history", { stays: guest.stays, nights: guest.nights, last: guest.lastDeparture ?? "" }) : t("firstStay")}
          </p>
        ) : value.kind === "customer" && value.customer.phone ? (
          <p className="text-ink-3">{value.customer.phone}</p>
        ) : null}
        {guest?.guest.vipNote ? <p className="text-ink-3">{guest.guest.vipNote}</p> : null}
        {guest ? <p className="text-ink-3">{t("primaryNote")}</p> : null}
      </div>
    );
  }

  return (
    <div className="space-y-1" data-testid="hotel-booking-person-search">
      <Input aria-label={t("search")} placeholder={t("search")} value={q} onChange={(event) => setQ(event.target.value)} />
      {hits.guests.length || hits.customers.length ? (
        <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-field border border-border">
          {hits.guests.map((hit) => (
            <li key={`g-${hit.guest.id}`}>
              <button type="button" className="block w-full px-2 py-1 text-start hover:bg-subtle" onClick={() => { setQ(""); onChange({ kind: "guest", hit }); }}>
                <span className="font-medium">{hit.guest.fullName}</span>
                {hit.guest.vip ? <Badge className="ms-2" variant="violet">{t("vip")}</Badge> : null}
                <span className="block text-ink-3">
                  {[hit.guest.phone, hit.guest.idNumber, hit.stays ? t("stays", { count: hit.stays }) : t("firstStay")].filter(Boolean).join(" · ")}
                </span>
              </button>
            </li>
          ))}
          {hits.customers.map((customer) => (
            <li key={`c-${customer.id}`}>
              <button type="button" className="block w-full px-2 py-1 text-start hover:bg-subtle" onClick={() => { setQ(""); onChange({ kind: "customer", customer }); }}>
                <span className="font-medium">{customer.name}</span>
                <Badge className="ms-2" variant="neutral">{t("customer")}</Badge>
                {customer.phone ? <span className="block text-ink-3">{customer.phone}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : q.trim().length >= 2 ? (
        <p className="text-ink-3">{t("none")}</p>
      ) : null}
    </div>
  );
}

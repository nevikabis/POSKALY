import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { ReservationsContent } from "@/components/restaurant/reservations-content";
import { requirePermission } from "@/lib/access/page-guard";
import { isDay } from "@/lib/dates/business-time";
import { businessTimeZone } from "@/lib/hr/hr-time-server";
import { bookingRange } from "@/lib/restaurant/booking-view";
import { readReservations } from "@/lib/restaurant/restaurant-reads";
import { restaurantBranches } from "@/lib/restaurant/restaurant-page";
import { firstParam } from "@/lib/restaurant/restaurant-view";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ branch?: string | string[]; date?: string | string[] }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "restaurant.reservations" });
  return { title: t("title"), robots: { index: false, follow: false } };
}

/**
 * RST16 (D-372): Restaurant → Reservations, a branch's table bookings (`restaurant.tables`; the layout asks for a
 * restaurant-type shop with the restaurant switched on): the day the address names (`?date=YYYY-MM-DD`, the business's
 * day), else today and the week after; the waitlist beside them.
 */
export default async function ReservationsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const query = await searchParams;
  const session = await requirePermission(locale, "restaurant.tables");
  const { branches, branch } = await restaurantBranches(session.user, query.branch);
  const timeZone = await businessTimeZone();
  const asked = firstParam(query.date);
  const day = isDay(asked) ? asked : null;
  const reads = branch ? await readReservations(branch.id, bookingRange(day, new Date(), timeZone), session.user) : null;
  return <ReservationsContent key={`${branch?.id ?? "none"}:${day ?? "upcoming"}`} branches={branches} branch={branch} day={day} timeZone={timeZone} reads={reads} />;
}

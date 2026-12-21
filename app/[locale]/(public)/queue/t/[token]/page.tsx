import type { Metadata } from "next";
import { setRequestLocale } from "next-intl/server";
import { requireFeature } from "@/lib/port-shims/page-feature";
import { QueueTicketPage } from "@/components/queue/queue-ticket-page";

interface PageProps {
  params: Promise<{ locale: string; token: string }>;
}

export const metadata: Metadata = { title: "Your ticket", robots: { index: false, follow: false } };

/** CG3 W4-T8 (OPS-D5, phone): `/{handle}/queue/t/{token}`: the customer's own ticket, live. The secret in the link is the credential. */
export default async function QueueTicketRoute({ params }: PageProps) {
  const { locale, token } = await params;
  setRequestLocale(locale);
  await requireFeature("services");
  return <QueueTicketPage token={token} />;
}

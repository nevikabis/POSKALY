import { setRequestLocale } from "next-intl/server";

interface LayoutProps {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}

export const dynamic = "force-dynamic";

/**
 * Pages a customer opens from a message, signed out (unsubscribe, feedback, the customer's own page, the queue ticket).
 * Each page draws its own frame (`PublicShopPage`, or the queue's full-screen one), as the pin's `(public)` pages do.
 */
export default async function PublicLayout({ children, params }: LayoutProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  return children;
}

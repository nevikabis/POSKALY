import { setRequestLocale } from "next-intl/server";

/** A paired kitchen screen deliberately bypasses the staff app shell and staff-page guards (its own cookie holds it to its branch's kitchen). */
export default async function KitchenScreenLayout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return children;
}

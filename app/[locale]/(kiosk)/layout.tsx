import { setRequestLocale } from "next-intl/server";

/** Customer kiosk surfaces deliberately bypass the staff app shell and staff-page guards. */
export default async function KioskLayout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return children;
}

import { requirePermission } from "@/lib/access/page-guard";
import { KiosksContent } from "@/components/settings/sections/kiosks/kiosks-content";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Settings → Kiosks: devices remain branch-scoped like registers. */
export default async function Page({ params }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, "settings.registers");
  return <KiosksContent />;
}

import { requirePermission } from "@/lib/access/page-guard";
import { RegistersContent } from "@/components/settings/sections/registers/registers-content";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Settings → Registers: the tills of the branches this account works at. */
export default async function Page({ params }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, "settings.registers");
  return <RegistersContent />;
}

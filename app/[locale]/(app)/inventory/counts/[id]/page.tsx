import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { CountSheet } from "@/components/inventory/count-sheet";
import { requirePermission } from "@/lib/access/page-guard";
import { NotFoundError } from "@/lib/api/errors";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { countPageData } from "@/lib/inventory/page-data";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** One count sheet. A count at a branch outside the viewer's scope is a 404. */
export default async function CountPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "inventory.view");
  const count = await countPageData(id, inventoryViewerOf(session.user)).catch((error: unknown) => {
    if (error instanceof NotFoundError) notFound();
    throw error;
  });
  return <CountSheet initial={count} />;
}

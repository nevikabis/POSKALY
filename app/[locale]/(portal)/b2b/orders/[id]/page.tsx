import { B2bOrderDetail } from "@/components/b2b/portal/b2b-orders";

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function Page({ params }: PageProps) {
  const { id } = await params;
  return <B2bOrderDetail id={id} />;
}

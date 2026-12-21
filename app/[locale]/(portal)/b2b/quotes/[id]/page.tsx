import { B2bQuoteDetail } from "@/components/b2b/portal/b2b-quotes";

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function Page({ params }: PageProps) {
  const { id } = await params;
  return <B2bQuoteDetail id={id} />;
}

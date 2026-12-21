import type { Metadata } from "next";
import { setRequestLocale } from "next-intl/server";
import { requireFeature } from "@/lib/port-shims/page-feature";
import { QueueIssue } from "@/components/queue/queue-issue";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ branch?: string | string[]; kiosk?: string | string[] }>;
}

export const metadata: Metadata = { title: "Take a number", robots: { index: false, follow: false } };

/** CG3 W4-T8 (OPS-D5): `/{handle}/queue/issue?branch=`: a kiosk (`&kiosk=1`) or a phone from the branch's queue QR. Public. */
export default async function QueueIssuePage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("services");
  const { branch, kiosk } = await searchParams;
  const branchId = typeof branch === "string" && /^[0-9a-f]{24}$/i.test(branch) ? branch.toLowerCase() : null;
  return <QueueIssue branchId={branchId} kiosk={kiosk === "1"} />;
}

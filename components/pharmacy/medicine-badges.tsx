"use client";

import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { medicineBadgesOf, type MedicineBadge } from "@/lib/pharmacy/medicine-view";
import { cn } from "@/lib/utils";

const TONE: Record<MedicineBadge, "info" | "violet" | "danger" | "warning" | "cyan"> = { rx: "info", controlled: "violet", highRisk: "danger", lasa: "warning", fridge: "cyan", frozen: "cyan" };

/**
 * BT T2 Pharmacy (D-758): a medicine's marks as badges (Rx, Controlled, High risk, Look-alike; BT T3, D-759: Fridge, Frozen), on its product page and at
 * the till's card and row. The look-alike badge names the products it looks like on hover. Nothing for none.
 */
export function MedicineBadges({
  medicine,
  className,
}: {
  medicine: { prescriptionRequired?: boolean; controlled?: boolean; highRisk?: boolean; lookAlikes?: readonly string[]; storage?: string | null } | null | undefined;
  className?: string;
}) {
  const t = useTranslations("pharmacy.marks.badge");
  const badges = medicineBadgesOf(medicine);
  if (badges.length === 0) return null;
  return (
    <span className={cn("inline-flex shrink-0 flex-wrap items-center gap-1", className)} data-medicine-badges="">
      {badges.map((badge) => (
        <Badge
          key={badge}
          variant={TONE[badge]}
          className="h-4 rounded px-1 text-caption font-semibold leading-none"
          title={badge === "lasa" ? medicine?.lookAlikes?.join(", ") : undefined}
          data-medicine-badge={badge}
        >
          {t(badge)}
        </Badge>
      ))}
    </span>
  );
}

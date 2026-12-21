"use client";

import { useTranslations } from "next-intl";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { ScrollText } from "@/components/icons/i/scroll-text";
import Link from "@/components/language/link";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

const HREF = {
  email: "/settings/email/deliveries",
  sms: "/settings/sms/deliveries",
} as const;

/** The way from Settings → Email (or SMS) to its delivery log. */
export function DeliveryLogLink({ kind }: { kind: "email" | "sms" }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <Link
      href={HREF[kind]}
      data-testid={`${kind}-delivery-log-link`}
      className="flex items-center gap-3 rounded-lg border border-border bg-card px-4 py-3 transition-colors hover:bg-muted/50"
    >
      <span
        aria-hidden
        className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
      >
        <ScrollText className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{tSafe("deliveryLogs.title", "Delivery log")}</span>
        <span className="block text-sm text-muted-foreground">
          {kind === "email"
            ? tSafe("deliveryLogs.email.linkHint", "Every email sent, what failed and why, and a resend for it.")
            : tSafe("deliveryLogs.sms.linkHint", "Every text sent, what the carrier said, and a resend for a failed one.")}
        </span>
      </span>
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" />
    </Link>
  );
}

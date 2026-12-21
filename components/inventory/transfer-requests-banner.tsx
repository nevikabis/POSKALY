"use client";

import { useTranslations } from "next-intl";
import { Inbox } from "@/components/icons/i/inbox";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/**
 * G3 (branch scope audit): the Transfers page's inbox line. Requests other
 * branches sent to the viewer's branches that still wait for an answer, with
 * a link to the filtered list. Nothing when there are none.
 */
export function TransferRequestsBanner({ count }: { count: number }) {
  const tSafe = useFallbackTranslator(useTranslations());
  if (count <= 0) return null;
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-status-violet-line bg-status-violet-soft px-3 py-2 text-small text-status-violet-ink"
      data-testid="transfer-requests-banner"
    >
      <span className="inline-flex items-center gap-2">
        <Inbox className="h-4 w-4 shrink-0" aria-hidden />
        {tSafe(
          "inventory.transfers.request.inbox",
          "{count, plural, one {# stock request is} other {# stock requests are}} waiting for your branch to approve or decline.",
          { count },
        )}
      </span>
      <Button size="sm" variant="secondary" asChild>
        <Link href="/inventory/transfers?status=requested">{tSafe("inventory.transfers.request.inboxAction", "See requests")}</Link>
      </Button>
    </div>
  );
}

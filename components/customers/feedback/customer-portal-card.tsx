"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { FormSection } from "@/components/common/form-layout";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";

/**
 * The customer's own page, as their profile sees it (CRM 2 P45): where the
 * link comes from, and "Revoke old links" for a phone that changed hands or a
 * link sent to the wrong person. Only for someone who may edit customers.
 */
export function CustomerPortalCard({ customerId }: { customerId: string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(() => `portal-revoke-${crypto.randomUUID()}`);

  const revoke = async () => {
    setBusy(true);
    try {
      await apiClient.delete(`/api/customers/${customerId}/portal-links`, { headers: { "Idempotency-Key": requestKey } });
      toast.success(tSafe("portal.staff.revoked", "Old links no longer open their page"));
      setConfirming(false);
      setRequestKey(`portal-revoke-${crypto.randomUUID()}`);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("portal.staff.revokeFailed", "The links were not revoked")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="customer-portal-card">
      <FormSection
        title={tSafe("portal.staff.title", "Their own page")}
        description={tSafe(
          "portal.staff.description",
          "A message whose words have {portal_link} carries a link to a page where they see their points, dues and receipts, and choose offers and language. Each link works for 90 days.",
          { portal_link: "{portal_link}" },
        )}
        fullWidth
      >
        <Button variant="secondary" size="sm" onClick={() => setConfirming(true)} data-testid="portal-revoke">
          {tSafe("portal.staff.revoke", "Revoke old links")}
        </Button>
      </FormSection>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        onConfirm={() => void revoke()}
        type="warning"
        title={tSafe("portal.staff.revokeTitle", "Revoke every link sent so far?")}
        description={tSafe(
          "portal.staff.revokeText",
          "Links already in their messages stop opening their page. Their next receipt or message brings a new one.",
        )}
        confirmText={tSafe("portal.staff.revoke", "Revoke old links")}
        cancelText={tSafe("common.cancel", "Cancel")}
        loading={busy}
      />
    </div>
  );
}

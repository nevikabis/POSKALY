"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Plus } from "@/components/icons/i/plus";
import { useTranslations } from "next-intl";
import { ClaimFormDialog, ClaimTable, useClaimSimpleActions } from "@/components/hr/claims/claim-ui";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { ClaimSetup, ClaimView } from "@/lib/hr/expense-claims";

/**
 * My work → Claims: the person's own expense claims (docs/HRM2_PLAN.md §4.18,
 * Q30), newest first: a new one with its receipt, a draft changed or sent,
 * one cancelled before it is paid back. Found by their session, never by an
 * id sent.
 */
export function MyClaimsTab(): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const [claims, setClaims] = useState<ClaimView[] | null>(null);
  const [setup, setSetup] = useState<ClaimSetup | null>(null);
  const [form, setForm] = useState<{ claim: ClaimView | null } | null>(null);

  const load = useCallback(async () => {
    try {
      const answer = await apiClient.get<{ claims: ClaimView[]; setup: ClaimSetup }>("/api/my-work/claims");
      setClaims(answer.claims);
      setSetup(answer.setup);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("myWork.claims.loadFailed", "Your claims could not be loaded")));
      setClaims([]);
    }
  }, [tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const simple = useClaimSimpleActions("/api/my-work/claims", () => void load());

  return (
    <Card data-testid="my-work-claims">
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle>{tSafe("myWork.claims.title", "My expense claims")}</CardTitle>
          <CardDescription>
            {tSafe("myWork.claims.description", "Spent your own money for the business? Claim it back with the receipt. Once approved it is paid back to you.")}
          </CardDescription>
        </div>
        <Button type="button" size="sm" onClick={() => setForm({ claim: null })} data-testid="my-claim-new">
          <Plus className="mr-1 h-4 w-4" />
          {tSafe("myWork.claims.new", "New claim")}
        </Button>
      </CardHeader>
      <CardContent>
        <ClaimTable
          claims={claims}
          base="/api/my-work/claims"
          testId="my-claim-list"
          actions={{ edit: (claim) => setForm({ claim }), submit: (claim) => void simple.submit(claim), cancel: (claim) => void simple.cancel(claim) }}
        />
      </CardContent>
      <ClaimFormDialog
        open={form !== null}
        onOpenChange={(open) => !open && setForm(null)}
        base="/api/my-work/claims"
        setup={setup}
        claim={form?.claim ?? null}
        onDone={() => {
          setForm(null);
          void load();
        }}
      />
    </Card>
  );
}

"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Plus } from "@/components/icons/i/plus";
import { ClaimDecideDialog, ClaimFormDialog, ClaimPayBackDialog, ClaimTable, useClaimSimpleActions, useClaimText } from "@/components/hr/claims/claim-ui";
import type { HrContentProps } from "@/components/hr/hr-tab-props";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs } from "@/components/ui/tabs";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { HrHeaderActions } from "@/components/hr/hr-page-shell";
import { toast } from "@/components/ui/toast-notification";
import { apiClient } from "@/lib/api/client";
import type { ClaimSetup, ClaimView } from "@/lib/hr/expense-claims";

type Filter = "open" | "to_pay" | "all";

/**
 * HR → Claims: everyone's expense claims the viewer may see (docs/HRM2_PLAN.md
 * §4.18, Q26): their branches' with `hr.approve_claims`, and their own team's
 * as its manager on the file. Claims waiting are decided here (or on HR →
 * Approvals), approved ones paid back, and a claim made for someone without
 * a login.
 */
export function ClaimsContent(_props: HrContentProps): ReactNode {
  const text = useClaimText();
  const { tSafe } = text;
  const [filter, setFilter] = useState<Filter>("open");
  const [claims, setClaims] = useState<ClaimView[] | null>(null);
  const [setup, setSetup] = useState<ClaimSetup | null>(null);
  const [form, setForm] = useState<{ claim: ClaimView | null } | null>(null);
  const [deciding, setDeciding] = useState<ClaimView | null>(null);
  const [paying, setPaying] = useState<ClaimView | null>(null);

  const load = useCallback(async () => {
    setClaims(null);
    try {
      const answer = await apiClient.get<{ claims: ClaimView[]; setup: ClaimSetup }>("/api/hr/claims", { query: { filter } });
      setClaims(answer.claims);
      setSetup(answer.setup);
    } catch (error) {
      toast.error(text.error(error));
      setClaims([]);
    }
  }, [filter, text]);

  useEffect(() => {
    void load();
  }, [load]);

  const simple = useClaimSimpleActions("/api/hr/claims", () => void load());
  const canMake = Boolean(setup && setup.people.length > 0);

  return (
    <div className="space-y-4" data-testid="hr-claims">
      {/* One header (S-C-4, 03 Expense claims): the page's own, with "Claim for someone" in it. */}
      {canMake ? (
        <HrHeaderActions>
          <Button type="button" onClick={() => setForm({ claim: null })} data-testid="hr-claim-new">
            <Plus className="me-1 h-4 w-4" />
            {tSafe("hr.claims.newFor", "Claim for someone")}
          </Button>
        </HrHeaderActions>
      ) : null}
      <Tabs value={filter} onValueChange={(value) => setFilter(value as Filter)}>
        <UnderlineTabsList>
          <UnderlineTabsTrigger value="open">{tSafe("hr.claims.filters.open", "Open")}</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="to_pay">{tSafe("hr.claims.filters.toPay", "To pay back")}</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="all">{tSafe("hr.claims.filters.all", "All")}</UnderlineTabsTrigger>
        </UnderlineTabsList>
      </Tabs>
      <Card>
        <CardContent className="space-y-3">
        <ClaimTable
          claims={claims}
          base="/api/hr/claims"
          showPerson
          testId="hr-claim-list"
          actions={{
            edit: (claim) => setForm({ claim }),
            submit: (claim) => void simple.submit(claim),
            cancel: (claim) => void simple.cancel(claim),
            decide: setDeciding,
            payBack: setPaying,
          }}
        />
        </CardContent>
      </Card>
      <ClaimFormDialog
        open={form !== null}
        onOpenChange={(open) => !open && setForm(null)}
        base="/api/hr/claims"
        setup={setup}
        claim={form?.claim ?? null}
        onDone={() => {
          setForm(null);
          void load();
        }}
      />
      <ClaimDecideDialog
        claim={deciding}
        onOpenChange={(open) => !open && setDeciding(null)}
        onDone={() => {
          setDeciding(null);
          void load();
        }}
      />
      <ClaimPayBackDialog
        claim={paying}
        setup={setup}
        onOpenChange={(open) => !open && setPaying(null)}
        onDone={() => {
          setPaying(null);
          void load();
        }}
      />
    </div>
  );
}

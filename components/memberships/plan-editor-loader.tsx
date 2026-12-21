"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/common/empty-state";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { ApiClientError, describeApiError } from "@/lib/api/client";
import { getPlan, type MembershipPlan, type PlanKind } from "@/lib/memberships/memberships-client";
import { PlanEditor } from "./plan-editor";

type Load = { state: "loading" } | { state: "error"; message: string; status?: number } | { state: "ready"; plan: MembershipPlan };

/** SV25: reads the plan the editor edits (a new plan needs no read), with the editor's own loading, error and not-found states. */
export function PlanEditorLoader({ planId, kind, canManage }: { planId: string | null; kind: PlanKind; canManage: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const reload = useCallback(() => {
    if (!planId) return;
    setLoad({ state: "loading" });
    getPlan(planId)
      .then((plan) => setLoad({ state: "ready", plan }))
      .catch((error) => setLoad({ state: "error", message: describeApiError(error, tSafe("cg3Memberships.loadFailed", "Could not load this")), status: error instanceof ApiClientError ? error.status : undefined }));
  }, [planId, tSafe]);
  useEffect(reload, [reload]);

  if (!planId) return <PlanEditor plan={null} kind={kind} canManage={canManage} />;
  if (load.state === "loading") {
    return (
      <div className="mx-auto w-full max-w-[1200px] space-y-4 px-4 py-6 sm:px-6 lg:px-8" aria-busy="true">
        <Skeleton className="h-12 w-72" />
        <Skeleton className="h-64 w-full max-w-[760px]" />
      </div>
    );
  }
  if (load.state === "error") {
    const missing = load.status === 404;
    return (
      <EmptyState
        kind="empty"
        icon={<CircleAlert />}
        tone={missing ? "neutral" : "danger"}
        title={missing ? tSafe("cg3Memberships.editor.notFound", "This plan was not found") : tSafe("cg3Memberships.errorTitle", "Could not load this")}
        description={missing ? undefined : load.message}
        primary={missing ? <Button asChild variant="outline"><Link href="/customers/memberships">{tSafe("cg3Memberships.title", "Memberships")}</Link></Button> : <Button variant="outline" onClick={reload}>{tSafe("cg3Memberships.retry", "Try again")}</Button>}
      />
    );
  }
  return <PlanEditor key={load.plan.version} plan={load.plan} kind={load.plan.kind} canManage={canManage} />;
}

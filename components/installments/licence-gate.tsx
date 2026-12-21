"use client";

import type { ReactNode } from "react";
import { ShieldAlert } from "@/components/icons/i/shield-alert";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/common/empty-state";
import { getSettings, type Licence, type SettingsAnswer } from "./installments-client";
import { formatDay, useSay } from "./format";
import { Banner } from "./parts";
import { useLoad } from "./use-load";

/**
 * IN15 Licence-gate notice. `notice`: "no_licence" replaces a page's body with the not-allowed panel; "expiring" and "lapsed" are
 * banners on IN1, IN2 and IN8 (and a lapsed licence removes only what makes new business: the pages hide "New application",
 * IN9, IN13, IN5 and the till button with `licenceOpen`; collecting keeps working). Plan feature off: the module is hidden.
 */
export function useInstallmentGate() {
  const { load, reload } = useLoad<SettingsAnswer>(getSettings, []);
  const licence: Licence | null = load.state === "ready" ? load.data.licence : null;
  const notice = licence?.notice ?? "none";
  return {
    load,
    reload,
    settings: load.state === "ready" ? load.data.settings : null,
    licence,
    /** New business (applications, plans, reschedule) is allowed. */
    licenceOpen: notice !== "no_licence" && notice !== "lapsed",
    blocked: notice === "no_licence",
  };
}

// CG3 (W3-J): Help and support's tickets (`/support`; the page opens no ticket from a query, so "New ticket" is its own button).
const SUPPORT_HREF = "/support";

export function LicencePanel({ country }: { country: string | null }) {
  const say = useSay();
  return (
    <EmptyState
      kind="forbidden"
      icon={<ShieldAlert />}
      tone="warning"
      title={say("licence.noneTitle", "Installments need a licence{where}", { where: country ? ` in ${country}` : "" })}
      description={say("licence.noneText", "Selling on installments is regulated here. It switches on for your shop once your licence is recorded.")}
      primary={<Button asChild><Link href={SUPPORT_HREF}>{say("licence.request", "Request activation")}</Link></Button>}
      secondary={<Button asChild variant="outline"><Link href="/help">{say("licence.whatNeeded", "What is needed")}</Link></Button>}
    />
  );
}

export function LicenceBanner({ licence }: { licence: Licence | null }) {
  const say = useSay();
  if (!licence) return null;
  const expires = licence.licence?.expiresOn ?? null;
  const when = expires ? formatDay(expires, "en", true) : "";
  if (licence.notice === "expiring") {
    return <Banner tone="warning" action={<Button asChild variant="outline" size="sm"><Link href={SUPPORT_HREF}>{say("licence.sendRenewal", "Send renewal")}</Link></Button>}>{say("licence.expiring", "Your installments licence expires on {date}. Send the renewed licence to keep selling on installments.", { date: when })}</Banner>;
  }
  if (licence.notice === "lapsed") {
    return <Banner tone="danger" action={<Button asChild variant="outline" size="sm"><Link href={SUPPORT_HREF}>{say("licence.sendRenewal", "Send renewal")}</Link></Button>}>{say("licence.lapsed", "Your installments licence expired on {date}. New contracts are paused. You can still collect payments on existing contracts.", { date: when })}</Banner>;
  }
  return null;
}

/** A page's body: the not-allowed panel while no licence is recorded, else the children. */
export function GatedBody({ gate, children }: { gate: ReturnType<typeof useInstallmentGate>; children: ReactNode }) {
  if (gate.blocked) return <LicencePanel country={gate.licence?.country ?? null} />;
  return <>{children}</>;
}

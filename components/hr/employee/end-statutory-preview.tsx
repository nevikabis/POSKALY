"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useMoney } from "@/components/accounting/accounting-ui";
import { apiClient } from "@/lib/api/client";
import type { StatutoryEndPreview } from "@/lib/hr/statutory";
import { useStatutoryText } from "./statutory-ui";

/**
 * In the end-of-employment dialog: the provident fund and gratuity due on the
 * last day (docs/HRM2_PLAN.md §4.8, §4.9). Ending the employment makes them
 * by the rules: a fund the business holds and gratuity go on the final pay
 * run as one-offs; a separate fund's payout is recorded. Pay data: shown only
 * to someone with `hr.view_pay` (the route refuses anyone else, and this
 * shows nothing).
 */
export function EndStatutoryPreview({ employeeId, endDate }: { employeeId: string; endDate: string | null }): ReactNode {
  const text = useStatutoryText();
  const { tSafe } = text;
  const money = useMoney();
  const [preview, setPreview] = useState<StatutoryEndPreview | null>(null);

  useEffect(() => {
    setPreview(null);
    if (!endDate) return;
    let live = true;
    apiClient
      .get<{ preview: StatutoryEndPreview }>(`/api/hr/employees/${employeeId}/statutory`, { query: { endDate } })
      .then((answer) => live && setPreview(answer.preview))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [employeeId, endDate]);

  if (!preview || (!preview.pf && !preview.gratuity)) return null;
  const { pf, gratuity } = preview;
  const pfNothing = pf !== null && pf.total === 0 && pf.memberFrom === null;

  return (
    <div className="space-y-1.5" data-testid="hr-end-statutory">
      <p className="text-sm font-medium">{tSafe("hr.pf.endTitle", "Provident fund and gratuity")}</p>
      <div className="text-muted-foreground space-y-1 text-sm">
        {preview.paidThrough ? (
          <p className="text-status-warning-ink">
            {tSafe("hr.pf.endPaidThrough", "A pay run already paid their last day, so nothing goes on a pay run: settle what is below by hand.")}
          </p>
        ) : null}
        {pf && pfNothing ? <p>{tSafe("hr.pf.endNotMember", "Not a member of the provident fund.")}</p> : null}
        {pf && !pfNothing ? (
          <>
            <p>
              {(pf.heldBy === "business"
                ? tSafe("hr.pf.endBusiness", "Provident fund paid out on the final pay run: {payout} (their own share {own}, and {vested} of the business's share {business}).", {
                    payout: money(pf.payout),
                    own: money(pf.employee),
                    vested: text.percent(pf.vestedPercent),
                    business: money(pf.employer),
                  })
                : tSafe("hr.pf.endFund", "The fund pays them {payout} (their own share {own}, and {vested} of the business's share {business}); posify records it.", {
                    payout: money(pf.payout),
                    own: money(pf.employee),
                    vested: text.percent(pf.vestedPercent),
                    business: money(pf.employer),
                  }))}
            </p>
            {pf.forfeit > 0 ? <p>{tSafe("hr.pf.endForfeit", "{amount} of the business's share is not vested and comes back to it.", { amount: money(pf.forfeit) })}</p> : null}
            <p>{tSafe("hr.pf.endFinalPeriod", "The final pay run settles its own period's shares the same way.")}</p>
          </>
        ) : null}
        {gratuity ? (
          gratuity.amount > 0 ? (
            <p>
              {tSafe("hr.gratuity.endDue", "Gratuity on the final pay run: {amount} ({years} counted, basic pay {basic} a month).", {
                amount: money(gratuity.amount),
                years: text.years(gratuity.countedYears),
                basic: money(gratuity.monthlyBasic),
              })}
            </p>
          ) : (
            <p>{tSafe("hr.gratuity.endShort", "No gratuity: it needs {min} years of service, they have {years}.", { min: gratuity.minYears, years: text.years(gratuity.serviceYears) })}</p>
          )
        ) : null}
        {gratuity && gratuity.provided > 0 ? (
          <p>{tSafe("hr.gratuity.endProvided", "{amount} is provided for it: the final pay run takes the gratuity out of that, and provides or releases the difference.", { amount: money(gratuity.provided) })}</p>
        ) : null}
      </div>
    </div>
  );
}

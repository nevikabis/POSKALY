"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { PagePrimary } from "@/components/common/section-page";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar } from "@/components/common/filters-bar";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { FileText } from "@/components/icons/i/file-text";
import { CustomerPicker, type PickedCustomer } from "@/components/jobs/job-pickers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { gymGet, gymPost, type Application, type PlanTerms } from "@/lib/gym/gym-api";
import type { GymCan } from "./gym-page";
import { MEMBER_TYPES } from "./members-section";
import { CustomerField, DialogActions } from "./gym-ui";

/**
 * BT G Gym & Club (D-779, 09 row 6): membership applications: taking one (the applicant, their type and plan wished, the
 * proposer and seconder: active members), the list by status, and the committee's decision: approve (the applicant, a
 * customer by then, becomes a member with a member no.) or refuse with a note; withdraw while pending. A committee vote on
 * the application decides it as well (Committee tab).
 */
export function ApplicationsSection({ can }: { can: GymCan }) {
  const t = useTranslations("gym.applications");
  const tm = useTranslations("gym.members");
  const [status, setStatus] = useState<"pending" | "approved" | "rejected" | "withdrawn" | "all">("pending");
  const [list, setList] = useState<Application[] | null>(null);
  const [plans, setPlans] = useState<PlanTerms[]>([]);
  const [draft, setDraft] = useState<{ applicantName: string; phone: string; customer: PickedCustomer | null; memberType: string; planId: string; proposer: PickedCustomer | null; seconder: PickedCustomer | null } | null>(null);
  const [deciding, setDeciding] = useState<{ id: string; customer: PickedCustomer | null; note: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [answer, terms] = await Promise.all([gymGet<{ applications: Application[] }>("/club/applications", { status }), gymGet<{ plans: PlanTerms[] }>("/plan-terms").catch(() => ({ plans: [] as PlanTerms[] }))]);
      setList(answer.applications);
      setPlans(terms.plans);
    } catch (error) {
      setList([]);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [status, t]);
  useEffect(() => void load(), [load]);

  const act = async (run: () => Promise<unknown>) => {
    try {
      await run();
      setDraft(null);
      setDeciding(null);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  const columns: RecordColumn[] = [
    { key: "applicant", head: t("applicant"), icon: FileText, width: "minmax(0,1.2fr)" },
    { key: "type", head: t("type"), width: "minmax(0,1fr)" },
    { key: "sponsors", head: t("sponsors"), width: "minmax(0,1fr)" },
    { key: "received", head: t("received"), width: "minmax(0,1.2fr)" },
    { key: "actions", width: "14rem" },
  ];
  const decidingRow = deciding && list ? list.find((row) => row.id === deciding.id) : undefined;

  return (
    <section className="space-y-3" data-testid="gym-applications">
      <PagePrimary>{(can.club || can.members) && !draft ? <Button onClick={() => setDraft({ applicantName: "", phone: "", customer: null, memberType: "regular", planId: "", proposer: null, seconder: null })}>{t("add")}</Button> : null}</PagePrimary>
      <FiltersBar>
        <NativeSelect aria-label={t("status")} value={status} onChange={(event) => setStatus(event.target.value as typeof status)}>
          {(["pending", "approved", "rejected", "withdrawn", "all"] as const).map((value) => <option key={value} value={value}>{t(`statuses.${value}`)}</option>)}
        </NativeSelect>
      </FiltersBar>

      {list && list.length === 0 ? (
        <EmptyState kind={status === "pending" ? "empty" : "filtered"} icon={<FileText />} title={t("empty")} />
      ) : (
        <RecordList columns={columns} aria-busy={!list}>
          {list ? (
            <RecordRows>
              {list.map((row) => {
                const sponsors = [row.proposedBy?.name, row.secondedBy?.name].filter(Boolean).join(", ") || "—";
                return (
                  <li key={row.id}>
                    <div className={RECORD_ROW}>
                      <RecordLead>
                        <span className="block truncate text-body font-semibold text-ink">{row.applicantName}{row.phone ? <span className="font-normal text-ink-3"> · {row.phone}</span> : null}</span>
                        <RecordFold className="truncate text-caption">{tm(`types.${row.memberType}`)} · {row.createdAt.slice(0, 10)}</RecordFold>
                      </RecordLead>
                      <RecordCell className="text-body text-ink-2">{tm(`types.${row.memberType}`)}{row.plan ? <span className="text-ink-3"> · {row.plan.name}</span> : null}</RecordCell>
                      <RecordCell className="text-body text-ink-2">{sponsors}</RecordCell>
                      <RecordCell className="text-body text-ink-2">{row.createdAt.slice(0, 10)} {row.status !== "pending" ? <Badge>{t(`statuses.${row.status}`)}</Badge> : null}{row.decisionNote ? <span className="text-ink-3"> · {row.decisionNote}</span> : null}</RecordCell>
                      <RecordEnd>
                        {row.status === "pending" ? (
                          <>
                            {can.committee ? <Button size="sm" variant="secondary" onClick={() => setDeciding({ id: row.id, customer: null, note: "" })}>{t("decide")}</Button> : null}
                            <Button size="sm" variant="quiet" onClick={() => void act(() => gymPost(`/club/applications/${row.id}/withdraw`))}>{t("withdraw")}</Button>
                          </>
                        ) : null}
                      </RecordEnd>
                    </div>
                  </li>
                );
              })}
            </RecordRows>
          ) : <RecordLoading rows={4} />}
        </RecordList>
      )}

      {draft ? (
        <FormDialog
          size="lg"
          testId="gym-application-form"
          title={t("add")}
          onClose={() => setDraft(null)}
          foot={
            <DialogActions
              cancel={t("cancel")}
              verb={t("save")}
              onCancel={() => setDraft(null)}
              disabled={!draft.applicantName.trim()}
              onConfirm={() =>
                void act(() =>
                  gymPost("/club/applications", {
                    applicantName: draft.applicantName,
                    phone: draft.phone.trim() || null,
                    customerId: draft.customer?.id ?? null,
                    memberType: draft.memberType,
                    planId: draft.planId || null,
                    proposedByCustomerId: draft.proposer?.id ?? null,
                    secondedByCustomerId: draft.seconder?.id ?? null,
                  }),
                )
              }
            />
          }
        >
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="gym-application-name" label={t("applicant")}><Input id="gym-application-name" value={draft.applicantName} onChange={(event) => setDraft({ ...draft, applicantName: event.target.value })} /></FormField>
              <FormField id="gym-application-phone" label={t("phone")}><Input id="gym-application-phone" value={draft.phone} onChange={(event) => setDraft({ ...draft, phone: event.target.value })} /></FormField>
              <FormField id="gym-application-type" label={t("type")}>
                <NativeSelect id="gym-application-type" value={draft.memberType} onChange={(event) => setDraft({ ...draft, memberType: event.target.value })}>
                  {MEMBER_TYPES.map((value) => <option key={value} value={value}>{tm(`types.${value}`)}</option>)}
                </NativeSelect>
              </FormField>
              <FormField id="gym-application-plan" label={t("plan")}>
                <NativeSelect id="gym-application-plan" value={draft.planId} onChange={(event) => setDraft({ ...draft, planId: event.target.value })}>
                  <option value="">{t("noPlan")}</option>
                  {plans.map((row) => <option key={row.planId} value={row.planId}>{row.planName}</option>)}
                </NativeSelect>
              </FormField>
            </div>
          </FormSection>
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5"><Label>{t("asCustomer")}</Label><CustomerPicker value={draft.customer} onChange={(customer) => setDraft({ ...draft, customer, applicantName: draft.applicantName || customer?.name || "" })} /></div>
              <div className="space-y-1.5"><Label>{t("proposer")}</Label><CustomerPicker value={draft.proposer} onChange={(proposer) => setDraft({ ...draft, proposer })} /></div>
              <div className="space-y-1.5"><Label>{t("seconder")}</Label><CustomerPicker value={draft.seconder} onChange={(seconder) => setDraft({ ...draft, seconder })} /></div>
            </div>
          </FormSection>
        </FormDialog>
      ) : null}

      {deciding && decidingRow ? (
        <FormDialog
          size="sm"
          testId="gym-application-decide"
          title={t("decide")}
          description={decidingRow.applicantName}
          onClose={() => setDeciding(null)}
          foot={
            <>
              <Button type="button" variant="secondary" onClick={() => void act(() => gymPost(`/club/applications/${deciding.id}/decide`, { decision: "reject", note: deciding.note || null }))}>{t("reject")}</Button>
              <Button type="button" disabled={!decidingRow.customerId && !deciding.customer} onClick={() => void act(() => gymPost(`/club/applications/${deciding.id}/decide`, { decision: "approve", customerId: deciding.customer?.id ?? null, note: deciding.note || null }))}>{t("approve")}</Button>
            </>
          }
        >
          <FormSection>
            {!decidingRow.customerId ? <CustomerField value={deciding.customer} onChange={(customer) => setDeciding({ ...deciding, customer })} /> : null}
            <FormField id="gym-application-note" label={t("note")}><Input id="gym-application-note" value={deciding.note} onChange={(event) => setDeciding({ ...deciding, note: event.target.value })} /></FormField>
          </FormSection>
        </FormDialog>
      ) : null}
    </section>
  );
}
